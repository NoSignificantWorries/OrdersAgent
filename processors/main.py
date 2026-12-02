from enum import unique
import logging
import time
from dataclasses import dataclass

from database.models import Document, Task, TaskStatus
from materials import parser
from minio import Minio

import materials
import table
import classify
from cloud import MinIOClient, get_bytes_object
from database import (
    DatabaseManager,
    DocumentRepository,
    EmailRepository,
    MappingRepository,
    TaskRepository,
    init_database,
)
from table.parser_v7 import ParsedFile

POLL_INTERVAL = 30
BUSY_INTERVAL = 5
# IDLE_INTERVAL = 120
IDLE_INTERVAL = 30
BATCH_SIZE = 10
MODEL_PATH = "classify/model.joblib"
ATTACHMENTS_BUCKET = "orders-attachments"
RESULTS_BUCKET = "results"

logger = logging.getLogger("mail_processor")


@dataclass
class Source:
    email_repo: EmailRepository
    task_repo: TaskRepository
    doc_repo: DocumentRepository
    material_repo: MappingRepository
    cloud: Minio
    classicator: classify.ClassifyEmail



class TaskProcesser:
    def __init__(self, sources: Source) -> None:
        self.sources = sources
        self.handlers = {
                    TaskStatus.NEW: self._new_task_handler,
                    TaskStatus.ML_CLASSIFIED: self._process_classified_task,
                    TaskStatus.MANUAL_REVIEW_DONE: self._process_manual_matching
                }

    def process(self, task: Task) -> None:
        handler = self.handlers.get(task.status)
        if handler:
            try:
                handler(task)
                return
            except Exception as err:
                pass

        self.sources.task_repo.mark_error(
            task.id, "Внутренняя ошибка сервера. Пожалуйста, сообщите разработчикам."
        )

    def _new_task_handler(self, task: Task) -> None:
        email = self.sources.email_repo.get_by_id(task.email_id)
        if email is None:
            self.sources.task_repo.mark_error(task.id, "Email not found")
            return

        documents = self.sources.doc_repo.get_by_email_id(task.email_id)
        file_names = [doc.filename for doc in documents if doc.filename]
        files = "\n".join(file_names).strip() if file_names else None

        parts = [email.email_subject or "", email.raw_email or "", files or ""]
        text = "\n\n".join(part for part in parts if part).strip()

        result = self.sources.classicator.run(text, file_names)

        self.sources.email_repo.set_ml_result(email.id, result.proba, result.class_index, result.decision)

        self.sources.task_repo.update_status(task.id, result.status)

    def _process_classified_task(self, task: Task) -> None:
        email = self.sources.email_repo.get_by_id(task.email_id)
        if email is None:
            return
        if email.model_decision is None:
            logger.error(f"Task {task.id}: Not classified yet")
            self.sources.task_repo.update_status(task.id, "new")
            return

        match email.model_decision:
            case "request":
                parsed, found, questions = self._process_files(task)
                targets = {}
                for part, data in found.items():
                    if data["target"] is None:
                        questions[part] = {"black-list": False, "target": data["target"], "article": data["article"]}
                    else:
                        targets[part] = {"target": data["target"]}
                if questions:
                    self.sources.task_repo.update_status(task.id, "materials_review", output_data=questions)
                    logger.info(f"Task {task.id}: Needs manual matching for material parts: f{questions}")
                else:
                    ...
            case "calculation":
                parsed, found, questions = self._process_files(task)
                targets = {}
                for part, data in found.items():
                    if data["target"] is None or data["article"] is None:
                        questions[part] = {"black-list": False, "target": data["target"], "article": data["article"]}
                    else:
                        targets[part] = {"target": data["target"], "article": data["article"]}
                if questions:
                    self.sources.task_repo.update_status(task.id, "materials_review", output_data=questions)
                    logger.info(f"Task {task.id}: Needs manual matching for material parts: f{questions}")
                else:
                    ...
            case "question":
                self.sources.task_repo.update_status(task.id, "question")
            case "claim":
                self.sources.task_repo.update_status(task.id, "claim")
            case _:
                logger.error(f"Task {task.id}: Unsupported class")
                self.sources.task_repo.mark_error(task.id, "Неподдерживаемый класс письма.")
                self.sources.task_repo.update_status(task.id, "error")

    def _process_document(self, task: Task, doc: Document) -> tuple[table.parser.ParsedFile | None, dict[str, materials.ParseResults], set[str], str]:
        filename = doc.minio_object_key
        file_data = get_bytes_object(self.sources.cloud, ATTACHMENTS_BUCKET, filename)
        if file_data is None:
            logger.error(f"Task {task.id}: Can't open file {filename}")
            return None, {}, set(), "Ошибка доступа к файлу"
        
        try:
            wb = table.loader.TableLoader().load(file_data)
        except Exception as err:
            return None, {}, set(), "Ошибка доступа к файлу"

        parsed = table.parser.ParserPipeline().run(wb)
        if not parsed:
            return None, {}, set(), "Пустой файл"

        unique_materials = parsed.unique_materials()

        # parsing materials (finding unique parts)
        unique_materials_dict = {}
        unique_parts = set()
        parser = materials.ParserV2(materials.DELIMETERS)
        for material in unique_materials.keys():
            parse_results = parser.parse(material)
            unique_materials_dict[material] = parse_results
            unique_parts |= set(parse_results.parts)
        
        return parsed, unique_materials_dict, unique_parts, ""
    
    def _find_parts_in_base(self, parts: set[str]) -> tuple[dict[str, dict[str, str | None]], dict[str, dict[str, str | bool | None]]]:
        matches = self.sources.material_repo.batch_find(list(parts))
        questions: dict[str, dict[str, str | bool | None]] = {}
        found: dict[str, dict[str, str | None]] = {}
        for part, part_match in matches.items():
            if part_match is None:
                questions[part] = {"black-list": False, "target": None, "target": None}
            elif part_match[2]:
                questions[part] = {"black-list": True, "target": None, "article": None}
            else:
                found[part] = {"target": part_match[0], "article": part_match[1]}
        return found, questions
            

    def _process_files(self, task: Task) -> tuple[list[ParsedFile], dict[str, dict[str, str | None]], dict[str, dict[str, str | bool | None]]]:
        documents = self.sources.doc_repo.get_by_email_id(task.email_id)

        parsed: list[ParsedFile] = []
        questions: dict[str, dict[str, str | bool | None]] = {}
        found: dict[str, dict[str, str | None]] = {}
        for doc in documents:
            parsed_file, materials, parts, err_msg = self._process_document(task, doc)
            if parsed_file is None:
                continue
            found_matches, doc_questions = self._find_parts_in_base(parts)
            parsed.append(parsed_file)
            found.update(found_matches)
            questions.update(doc_questions)

        return parsed, found, questions

    def _process_manual_matching(self, task: Task) -> None:
        if task.manual_decision is None:
            self.sources.task_repo.update_status(task.id, "error")
            logger.info(f"Task {task.id}: Empty answers")
            self.sources.task_repo.mark_error(task.id, "Не обнаружено ввода от пользователя.")
            return

        user_matches = {p: (m["target"], m["article"], m["black-list"])
                        for p, m in task.manual_decision.items()}
        matches_flat = [(part, *data) for part, data in user_matches.items()]
        self.sources.material_repo.batch_add(matches_flat)
        self.sources.task_repo.update_status(task.id, "ml_classified")

    def _process_request(self, task: Task, files: list[ParsedFile], found: dict[str, dict[str, str | None]],
                         questions: dict[str, dict[str, bool | None]]) -> None:
        ...



def main_loop(source: Source) -> None:
    processer = TaskProcesser(source)
    while True:
        try:
            while True:
                pending = source.task_repo.fetch_pending(limit=BATCH_SIZE)
                if not pending:
                    break

                for task in pending:
                    try:
                        processer.process(task)
                    except Exception:
                        source.task_repo.update_status(task.id, "error")
                        source.task_repo.mark_error(task.id, "Внутренняя ошибка сервера. Пожалуйста, сообщите разработчикам.")

            if source.task_repo.has_manual():
                interval = BUSY_INTERVAL
            else:
                interval = IDLE_INTERVAL

            time.sleep(interval)

        except KeyboardInterrupt:
            break
        except Exception:
            time.sleep(POLL_INTERVAL)


def main() -> None:
    init_database(pool_size=5)

    source = Source(
        EmailRepository(),
        TaskRepository(),
        DocumentRepository(),
        MappingRepository(),
        MinIOClient.get_client(),
        classify.ClassifyEmail(MODEL_PATH)
    )

    try:
        main_loop(source)
    finally:
        DatabaseManager.close()


if __name__ == "__main__":
    main()


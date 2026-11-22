(function () {
    function getReplySignatureHelpers() {
        const composeApi = window.MailCompose || {};

        return {
            appendSignatureIfMissing:
                typeof composeApi.appendSignatureIfMissing === "function"
                    ? composeApi.appendSignatureIfMissing
                    : (body) => String(body || "").trim(),
            ensureUserSignature:
                typeof composeApi.ensureUserSignature === "function"
                    ? composeApi.ensureUserSignature
                    : async () => "",
        };
    }

    function sanitizeHtmlKeepTables(html) {
        const allowedTags = new Set([
            "p",
            "div",
            "br",
            "span",
            "b",
            "strong",
            "i",
            "em",
            "u",
            "a",
            "ul",
            "ol",
            "li",
            "table",
            "thead",
            "tbody",
            "tfoot",
            "tr",
            "th",
            "td",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "blockquote",
            "pre",
            "code",
        ]);

        const allowedAttrs = new Set([
            "href",
            "title",
            "colspan",
            "rowspan",
        ]);

        let doc;
        try {
            doc = new DOMParser().parseFromString(String(html || ""), "text/html");
        } catch (error) {
            console.warn("Не удалось распарсить HTML письма", error);
            return "";
        }

        doc.querySelectorAll(
            [
                "script",
                "style",
                "noscript",
                "iframe",
                "object",
                "embed",
                "form",
                "input",
                "button",
                "textarea",
                "select",
                "option",
                "link",
                "meta",
                "base",
                "svg",
                "math",
            ].join(", "),
        ).forEach((node) => node.remove());

        Array.from(doc.body.querySelectorAll("*")).forEach((element) => {
            const tagName = element.tagName.toLowerCase();

            if (!allowedTags.has(tagName)) {
                const parent = element.parentNode;

                while (element.firstChild) {
                    parent.insertBefore(element.firstChild, element);
                }

                element.remove();
                return;
            }

            Array.from(element.attributes).forEach((attr) => {
                const attrName = attr.name.toLowerCase();

                if (!allowedAttrs.has(attrName)) {
                    element.removeAttribute(attr.name);
                }
            });

            if (tagName === "a") {
                const href = String(element.getAttribute("href") || "").trim();

                if (
                    href &&
                    !/^(https?:|mailto:|tel:|#|\/)/i.test(href)
                ) {
                    element.removeAttribute("href");
                }
            }
        });

        return doc.body.innerHTML.trim();
    }

    function prependSignatureToReplyDraft(draftBody, signatureText) {
        const body = String(draftBody || "").trim();
        const rawSignature = String(signatureText || "").trim();
        const replySpace = "\n\n";

        if (!rawSignature) {
            return body ? `${replySpace}${body}` : "";
        }

        const formattedSignature = /^--(?:\r?\n|$)/.test(rawSignature)
            ? rawSignature
            : `--\n${rawSignature}`;

        return `${replySpace}${formattedSignature}\n\n${body}`;
    }

    function getDisplayDocuments(email) {
        const docs = Array.isArray(email?.documents) ? email.documents : [];
        const seenNames = new Set();

        return docs.filter((doc) => {
            const documentName = String(doc?.document_name ?? "").trim();
            if (!documentName) return false;

            const key = documentName.toLowerCase();
            if (seenNames.has(key)) return false;

            seenNames.add(key);
            return true;
        });
    }

    function canCloseTask(email) {
        if (email?.archived === true) return false;

        // const status = String(
        //     email?.task_status || email?.taskstatus || email?.task?.status || email?.status || "",
        // ).toLowerCase();

        // return ["question", "error", "completed"].includes(status);

        return true;
    }

    function canUnarchiveTask(email) {
        return email?.archived === true;
    }

    function canMarkUnread() {
        return window.location.pathname === "/inbox";
    }

    function isEditingReplyInput() {
        const active = document.activeElement;
        return !!(
            active &&
            active.classList &&
            active.classList.contains("reply-body-input")
        );
    }

    function isReplyInputProtected(state) {
        const selectedId = state.selectedEmailId;

        return (
            isEditingReplyInput() ||
            state.isReplyInputFocused === true ||
            state.isReplyInputComposing === true ||
            state.isReplyFileDialogOpen === true ||
            (selectedId != null && state.openReplyForms?.has(selectedId) === true)
        );
    }

    function bindReplyInputEvents({ input, email, deps }) {
        if (!input) return;

        const { state, refreshEmailsSilently } = deps;
        const realEmailId = Number(email.email_id || email.emailid || email.id);

        if (!state.replyDrafts) {
            state.replyDrafts = new Map();
        }

        if (typeof state.isReplyInputComposing === "undefined") {
            state.isReplyInputComposing = false;
        }

        input.addEventListener("focus", () => {
            state.isReplyInputFocused = true;
        });

        input.addEventListener("blur", (e) => {
            state.isReplyInputFocused = false;
            state.isReplyInputComposing = false;
            state.replyDrafts.set(realEmailId, e.target.value);

            const nextFocused = e.relatedTarget;
            const isReplyActionTarget =
                nextFocused &&
                (nextFocused.id === "reply-send-btn" ||
                nextFocused.id === "reply-cancel-btn" ||
                nextFocused.id === "reply-toggle-btn");

            if (isReplyActionTarget) {
                return;
            }

            setTimeout(() => {
                if (state.pendingSilentRefresh && !isReplyInputProtected(state)) {
                    state.pendingSilentRefresh = false;
                    refreshEmailsSilently();
                }
            }, 0);
        });

        input.addEventListener("compositionstart", () => {
            state.isReplyInputComposing = true;
        });

        input.addEventListener("compositionend", (e) => {
            state.isReplyInputComposing = false;
            state.replyDrafts.set(realEmailId, e.target.value);

            if (state.pendingSilentRefresh && !isReplyInputProtected(state)) {
                state.pendingSilentRefresh = false;
                refreshEmailsSilently();
            }
        });

        input.addEventListener("input", (e) => {
            state.replyDrafts.set(realEmailId, e.target.value);

            if (e.isComposing) {
                state.isReplyInputComposing = true;
            }
        });
    }

    const getThreadCountLabel = (count) => {
        const mod10 = count % 10;
        const mod100 = count % 100;

        if (mod10 === 1 && mod100 !== 11) return `${count} письмо`;
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
            return `${count} письма`;
        }
        return `${count} писем`;
    };

    async function loadEmailThread(emailId) {
        const resp = await fetch(`/api/emails/${emailId}/thread?source=inbox`, {
            credentials: "same-origin",
        });

        if (!resp.ok) {
            let detail = `Не удалось загрузить цепочку (${resp.status})`;

            try {
                const data = await resp.json();
                if (data?.detail) {
                    detail = data.detail;
                }
            } catch (_) {}

            throw new Error(detail);
        }

        const data = await resp.json();
        return Array.isArray(data?.items) ? data.items : [];
    }

    
    function extractDisplayBodyFromRawEmail(value) {
        const raw = String(value || "").replace(/\r\n/g, "\n");

        if (!raw.trim()) {
            return "";
        }

        const headerBodySeparator = raw.indexOf("\n\n");
        let body = headerBodySeparator >= 0 ? raw.slice(headerBodySeparator + 2) : raw;

        body = body
            .replace(/\n{3,}/g, "\n\n")
            .trim();

        return body;
    }


    function normalizeThreadItem(threadEmail) {
        const subject =
            threadEmail?.subject ||
            threadEmail?.emailsubject ||
            "(без темы)";

        const rawSource =
            threadEmail?.content ||
            threadEmail?.rawemail ||
            "";

        const rawText =
            threadEmail?.thread_source === "sent"
                ? extractDisplayBodyFromRawEmail(rawSource)
                : rawSource;

        // const preview =
        //     threadEmail?.preview ||
        //     String(rawText)
        //         .replace(/\r/g, "\n")
        //         .replace(/\n{2,}/g, "\n")
        //         .replace(/\s+/g, " ")
        //         .trim();

        const date =
            threadEmail?.date ||
            threadEmail?.emaildate ||
            threadEmail?.createdat ||
            threadEmail?.sentat ||
            null;

        const sender =
            threadEmail?.sender ||
            threadEmail?.emailfrom ||
            "Без отправителя";

        const mailbox =
            threadEmail?.mailbox ||
            threadEmail?.toheader ||
            "";

        return {
            ...threadEmail,
            id: Number(threadEmail?.source_id || threadEmail?.id || threadEmail?.emailid || 0),
            email_id: Number(threadEmail?.emailid || threadEmail?.email_id || 0),
            source_id: Number(threadEmail?.source_id || threadEmail?.id || threadEmail?.emailid || 0),
            source_type: threadEmail?.thread_source || threadEmail?.source_type || "inbox",
            thread_source: threadEmail?.thread_source || threadEmail?.source_type || "inbox",
            subject,
            content: rawText,
            //preview,
            date,
            sender,
            mailbox,
        };
    }

    function openSentThreadEmailFromInbox(threadEmail) {
        const sentEmailId = Number(threadEmail?.source_id || 0);
        if (!Number.isFinite(sentEmailId) || sentEmailId <= 0) {
            alert("Не удалось определить исходящее письмо для перехода.");
            return;
        }

        const params = new URLSearchParams();
        params.set("selected_email_id", String(sentEmailId));
        params.set("selected_source", "sent");

        window.location.href = `/sent?${params.toString()}`;
    }

    async function openInboxThreadEmailFromInbox(targetSourceId, selectEmail) {
        if (!Number.isFinite(Number(targetSourceId)) || Number(targetSourceId) <= 0) {
            alert("Не удалось определить входящее письмо для перехода.");
            return;
        }

        if (typeof selectEmail !== "function") {
            throw new Error("Функция выбора письма не подключена");
        }

        await selectEmail(Number(targetSourceId), { historyMode: "push" });
    }

    async function renderEmailCard(email, deps) {
        const {
            state,
            escapeHtml,
            formatDate,
            formatTimeOnly,
            formatDateTime,
            getStatusName,
            decisionOptions,
            mapTaskStatusToUiStatus,
            downloadEmailAttachments,
            getDisplayDocuments,
            canCloseTask,
            canUnarchiveTask,
            renderEmailList,
            updateUnreadCount,
            highlightSelectedEmail,
            selectEmail,
            closeOpenedEmail,
            closeAndMarkUnread,
            refreshEmailsSilently,
            loadReplyDraft,
            getThreadMessages,
            isThreadExpanded,
            toggleThreadExpanded,
            threadCache,
        } = deps;

        const commentApi = window.MailComments || {};

        const cfg = window.MAILPAGECONFIG || {};

        const emailSubject = email.subject || email.emailsubject || "(без темы)";
        const emailSender = email.sender || email.emailfrom || "Без отправителя";
        const emailDate = email.date || email.emaildate || email.createdat || null;
        const emailTo = String(email.toheader ?? email.to_header ?? "").trim();
        const emailCc = String(email.ccheader ?? email.cc_header ?? "").trim();
        const emailContentSource = email.content || email.rawemail || "";

        const rawContent = String(emailContentSource || "")
            .replace(/\r\n/g, "\n")
            .trim();

        const { decodeHtmlEntities, hasHtmlMarkup } = window.MailFormatters || {};

        const decodedContent =
            typeof decodeHtmlEntities === "function"
                ? decodeHtmlEntities(rawContent)
                : rawContent;

        const isHtmlContent =
            typeof hasHtmlMarkup === "function"
                ? hasHtmlMarkup(decodedContent)
                : false;

        let formattedContent;

        if (!rawContent) {
            formattedContent = "<p>...</p>";
        } else if (isHtmlContent) {
            formattedContent = sanitizeHtmlKeepTables(decodedContent);
        } else {
            formattedContent = escapeHtml(rawContent);
        }

        const docsWithName = getDisplayDocuments(email);
        const realEmailId = Number(email.email_id || email.emailid || email.id);

        let threadMessages = [];
        const cacheKey = realEmailId;

        if (threadCache && threadCache.has(cacheKey)) {
            threadMessages = threadCache.get(cacheKey);
        } else {
            try {
                const rawThreadItems = await loadEmailThread(realEmailId);
                threadMessages = rawThreadItems.map(normalizeThreadItem);
                if (threadCache) {
                    threadCache.set(cacheKey, threadMessages);
                }
            } catch (error) {
                console.error("Не удалось загрузить цепочку через API, используем локальный fallback", error);

                const threadMessagesRaw =
                    typeof getThreadMessages === "function" ? getThreadMessages(email) : [email];

                const fallback = Array.isArray(threadMessagesRaw) && threadMessagesRaw.length
                    ? threadMessagesRaw
                    : [email];

                threadMessages = fallback.map(normalizeThreadItem);

                if (threadCache) {
                    threadCache.set(cacheKey, threadMessages);
                }
            }
        }

        const hasThread = threadMessages.length > 1;
        const threadExpanded =
            hasThread && typeof isThreadExpanded === "function"
                ? isThreadExpanded(email.id)
                : false;

        const threadChevron = threadExpanded ? "▼" : "▶";

        const threadBlock = hasThread
            ? `
                <div class="email-thread-block">
                    <button
                        type="button"
                        id="thread-toggle-btn-${email.id}"
                        class="email-thread-toggle"
                        aria-expanded="${threadExpanded ? "true" : "false"}"
                        aria-controls="email-thread-panel-${email.id}"
                    >
                        <span class="email-thread-toggle-icon" aria-hidden="true">${threadChevron}</span>
                        <span class="email-thread-toggle-text">Цепочка: ${getThreadCountLabel(threadMessages.length)}</span>
                    </button>

                    <div
                        id="email-thread-panel-${email.id}"
                        class="email-thread-panel"
                        ${threadExpanded ? "" : "hidden"}
                    >
                        <div class="email-thread-timeline">
                            ${threadMessages
                                .map((threadEmail) => {
                                    const threadSource = String(threadEmail.thread_source || threadEmail.source_type || "inbox");
                                    const threadSourceId = Number(threadEmail.source_id || 0);

                                    const currentThreadSource = String(email.thread_source || email.source_type || "inbox");
                                    const currentSourceId = Number(email.source_id || realEmailId || 0);

                                    const isCurrent =
                                        threadSource === currentThreadSource &&
                                        threadSourceId === currentSourceId;

                                    const preview = "";

                                    return `
                                        <button
                                            type="button"
                                            class="email-thread-item ${isCurrent ? "is-current" : ""}"
                                            data-thread-source="${escapeHtml(threadSource)}"
                                            data-thread-source-id="${escapeHtml(String(threadSourceId))}"
                                        >
                                            <span class="email-thread-marker" aria-hidden="true"></span>

                                            <span class="email-thread-item-main">
                                                <span class="email-thread-item-top">
                                                    <span class="email-thread-sender">${
                                                        (threadEmail.thread_source === "sent")
                                                            ? `Исходящее: ${escapeHtml(threadEmail.sender || threadEmail.emailfrom || "Без отправителя")}`
                                                            : escapeHtml(threadEmail.sender || threadEmail.emailfrom || "Без отправителя")
                                                    }</span>
                                                    ${
                                                        isCurrent
                                                            ? '<span class="email-thread-current-badge">Текущее</span>'
                                                            : ""
                                                    }
                                                </span>

                                                <span class="email-thread-item-meta">
                                                    ${threadEmail.date ? `${escapeHtml(formatDate(threadEmail.date))} ${escapeHtml(formatTimeOnly(threadEmail.date))}` : "Дата неизвестна"}
                                                </span>

                                                <span class="email-thread-item-subject">
                                                    ${escapeHtml(threadEmail.subject || threadEmail.emailsubject || "(без темы)")}
                                                </span>
                                            </span>
                                        </button>
                                    `;
                                })
                                .join("")}
                        </div>
                    </div>
                </div>
            `
            : "";

        const attachmentBlock = docsWithName.length
            ? `
                <div class="email-attachments">
                    <strong>Вложения:</strong>
                    <ul>
                        ${docsWithName
                            .map(
                                (doc) => `
                                    <li>${escapeHtml(doc.document_name)}</li>
                                `,
                            )
                            .join("")}
                    </ul>
                    <button class="save-all-attachments-btn" data-email-id="${realEmailId}">
                        Скачать
                    </button>
                </div>
            `
            : "";

        const decisionValue = email.model_decision || "";
        const decisionHtml = decisionOptions
            .map(
                (opt) => `
                    <option value="${escapeHtml(opt.value)}" ${
                        opt.value === decisionValue ? "selected" : ""
                    }>
                        ${escapeHtml(opt.label)}
                    </option>
                `,
            )
            .join("");

        const taskStatusName = getStatusName(email.status);

        const decisionBlock =
            email.task && cfg.allowDecisionEdit !== false
                ? `
                    <div class="email-bottom-decision">
                        <select id="decision-select" class="decision-select email-bottom-select" aria-label="Класс письма">
                            ${decisionHtml}
                        </select>
                        <button id="decision-save-btn" class="decision-save-btn email-bottom-btn email-bottom-btn-save">Сохранить</button>
                    </div>
                `
                : "";

        const closeTaskBlock =
            cfg.allowCloseTask !== false && canCloseTask(email) && email.task?.id
                ? `
                    <button id="close-task-btn" class="close-task-btn email-bottom-btn email-bottom-btn-danger">
                        Закрыть задачу
                    </button>
                `
                : "";

        let errorIconHtml = "";
        if (email.status === "error") {
            const errorText = email.task?.error_message || "Ошибка неизвестна";
            errorIconHtml = `
                <div class="error-tooltip-container">
                    <div class="error-question-mark" data-tooltip="${escapeHtml(errorText)}">?</div>
                </div>
            `;
        }

        const unarchiveTaskBlock = canUnarchiveTask(email)
                ? `
                    <button id="unarchive-task-btn" class="close-task-btn email-bottom-btn email-bottom-btn-danger">
                        Вернуть во входящие
                    </button>
                `
                : "";

        const emailView = document.getElementById("emailView");
        if (!emailView) return;

        const { ensureUserSignature } = getReplySignatureHelpers();
        const savedReplyDraft = state.replyDrafts?.get(realEmailId) || "";
        const shouldShowReplyForm = state.openReplyForms?.has(realEmailId) === true;

        if (!state.replyModes) {
            state.replyModes = new Map();
        }
        if (!state.replyRecipients) {
            state.replyRecipients = new Map();
        }

        const savedReplyAll = state.replyModes.get(realEmailId) === true;
        const savedReplyRecipients = state.replyRecipients.get(realEmailId) || "";

        emailView.innerHTML = `
            <div class="email-card">
                <div class="email-header">
                    <div class="email-header-top">
                        <div class="email-subject-row">
                            ${
                                email.has_comment
                                    ? `
                                        <button
                                            type="button"
                                            class="email-comment-indicator-btn"
                                            id="email-comment-indicator-btn"
                                            aria-label="Просмотреть комментарий"
                                            title="Просмотреть комментарий"
                                        >
                                            <img
                                                src="/static/images/comment.svg"
                                                alt=""
                                                aria-hidden="true"
                                                class="email-comment-indicator-icon"
                                            >
                                        </button>
                                    `
                                    : ""
                            }
                            <div class="email-subject">${escapeHtml(emailSubject)}</div>
                        </div>

                        <div class="email-header-actions">
                            <div class="status-block">
                                <div class="status-info">
                                    <span class="status-label">Состояние:</span>
                                    <div class="status-display status-${escapeHtml(email.status)}">
                                        ${escapeHtml(taskStatusName)}
                                    </div>
                                    ${errorIconHtml}
                                </div>
                            </div>

                            ${
                                canMarkUnread()
                                    ? `
                                        <div class="email-actions-menu-wrap">
                                            <button
                                                type="button"
                                                class="email-icon-btn"
                                                id="email-actions-toggle-btn"
                                                aria-label="Действия с письмом"
                                                title="Действия"
                                            >
                                                <span aria-hidden="true">⋯</span>
                                            </button>

                                            <div class="email-actions-menu" id="email-actions-menu" hidden>
                                                <button
                                                    type="button"
                                                    class="email-actions-menu-item"
                                                    id="email-comment-btn"
                                                >
                                                    Комментарий
                                                </button>

                                                <button
                                                    type="button"
                                                    class="email-actions-menu-item"
                                                    id="mark-unread-btn"
                                                >
                                                    Пометить непрочитанным
                                                </button>
                                            </div>
                                        </div>
                                    `
                                    : ""
                            }

                            <button
                                type="button"
                                class="email-icon-btn"
                                id="close-email-btn"
                                aria-label="Закрыть письмо"
                                title="Закрыть"
                            >
                                <span aria-hidden="true">×</span>
                            </button>
                        </div>
                    </div>

                    <div class="email-meta">
                        <div><strong>От:</strong> ${escapeHtml(emailSender)}</div>

                        <div style="white-space: normal; overflow-wrap: anywhere;">
                            <strong>Кому:</strong> ${escapeHtml(emailTo || "Не указано")}
                        </div>

                        ${
                            emailCc
                                ? `
                                    <div style="white-space: normal; overflow-wrap: anywhere;">
                                        <strong>Копия:</strong> ${escapeHtml(emailCc)}
                                    </div>
                                `
                                : ""
                        }

                        <div><strong>Дата:</strong> ${emailDate ? `${escapeHtml(formatDate(emailDate))} ${escapeHtml(formatTimeOnly(emailDate))}` : "Дата неизвестна"}</div>
                    </div>
                </div>

                ${threadBlock}

                <div class="email-divider"></div>

                ${attachmentBlock}

                <div class="email-body">${formattedContent}</div>

                <div class="reply-block">
                    <div
                        id="reply-form-block"
                        class="reply-form-block"
                        ${shouldShowReplyForm ? "" : "hidden"}
                    >
                        <div
                            id="reply-mode-label"
                            class="decision-label"
                            style="margin-bottom: 8px;"
                        >${savedReplyAll ? "Ответить всем" : "Ответить"}</div>

                        <div style="margin-bottom: 12px; white-space: normal; overflow-wrap: anywhere;">
                            <strong>Кому:</strong>
                            <span id="reply-recipients">${escapeHtml(savedReplyRecipients)}</span>
                        </div>

                        <label for="reply-body-input" class="decision-label">Текст ответа</label>
                        <textarea
                            id="reply-body-input"
                            class="reply-body-input"
                            rows="8"
                            placeholder="Введите текст ответа..."
                        ></textarea>

                        <div id="reply-files-list" class="reply-files-list"></div>

                        <div class="reply-actions">
                            <button type="button" id="reply-send-btn" class="reply-btn reply-btn-primary">
                                Отправить
                            </button>

                            <button type="button" id="reply-cancel-btn" class="reply-btn reply-btn-secondary">
                                Отмена
                            </button>

                            <input
                                id="reply-files-input"
                                class="reply-files-input-native"
                                type="file"
                                multiple
                                aria-label="Добавить вложения"
                                title="Добавить вложения"
                            />
                        </div>
                    </div>
                </div>

                <div class="email-bottom-actions">
                    <div class="email-bottom-actions-inner">
                        <div class="email-bottom-actions-left">
                            <button
                                type="button"
                                id="reply-toggle-btn"
                                class="reply-btn reply-btn-primary"
                                ${shouldShowReplyForm ? "hidden" : ""}
                            >
                                Ответить
                            </button>

                            <button
                                type="button"
                                id="reply-all-toggle-btn"
                                class="reply-btn reply-btn-primary"
                                ${shouldShowReplyForm ? "hidden" : ""}
                            >
                                Ответить всем
                            </button>

                            <button
                                type="button"
                                id="forward-toggle-btn"
                                class="reply-btn reply-btn-primary"
                            >
                                Переслать
                            </button>
                        </div>

                        <div class="email-bottom-actions-right">
                            ${decisionBlock}
                            ${closeTaskBlock}
                            ${unarchiveTaskBlock}
                        </div>
                    </div>
                </div>

            </div>
        `;

        const closeEmailBtn = document.getElementById("close-email-btn");
        if (closeEmailBtn) {
            closeEmailBtn.addEventListener("click", () => {
                closeOpenedEmail();
            });
        }

        const threadToggleBtn = document.getElementById(`thread-toggle-btn-${email.id}`);
        const threadPanel = document.getElementById(`email-thread-panel-${email.id}`);

        if (threadToggleBtn && threadPanel) {
            threadToggleBtn.addEventListener("click", () => {
                if (typeof toggleThreadExpanded === "function") {
                    toggleThreadExpanded(email.id);
                }

                const expanded =
                    typeof isThreadExpanded === "function"
                        ? isThreadExpanded(email.id)
                        : false;

                threadToggleBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
                threadPanel.hidden = !expanded;

                const icon = threadToggleBtn.querySelector(".email-thread-toggle-icon");
                if (icon) {
                    icon.textContent = expanded ? "▼" : "▶";
                }
            });

            threadPanel.addEventListener("click", async (event) => {
                const target = event.target.closest("[data-thread-source][data-thread-source-id]");
                if (!target) return;

                event.stopPropagation();

                const targetSource = String(target.dataset.threadSource || "");
                const targetSourceId = Number(target.dataset.threadSourceId || 0);

                if (!targetSource || !Number.isFinite(targetSourceId) || targetSourceId <= 0) {
                    return;
                }

                const currentThreadSource = String(email.thread_source || email.source_type || "inbox");
                const currentSourceId = Number(email.source_id || realEmailId || 0);

                const isCurrentEmail =
                    targetSource === currentThreadSource &&
                    targetSourceId === currentSourceId;

                if (isCurrentEmail) {
                    return;
                }

                const targetThreadEmail = threadMessages.find(
                    (item) =>
                        String(item.thread_source || item.source_type || "inbox") === targetSource &&
                        Number(item.source_id || 0) === targetSourceId,
                );

                if (!targetThreadEmail) {
                    alert("Не удалось найти письмо в цепочке.");
                    return;
                }

                if (targetSource === "inbox") {
                    await openInboxThreadEmailFromInbox(targetSourceId, selectEmail);
                    return;
                }

                if (targetSource === "sent") {
                    openSentThreadEmailFromInbox(targetThreadEmail);
                    return;
                }

                alert("Неизвестный тип письма в цепочке.");
            });
        }

        const replyToggleBtn = document.getElementById("reply-toggle-btn");
        const replyAllToggleBtn = document.getElementById("reply-all-toggle-btn");
        const replyRecipientsEl = document.getElementById("reply-recipients");
        const replyModeLabel = document.getElementById("reply-mode-label");
        const forwardToggleBtn = document.getElementById("forward-toggle-btn");
        const replyFormBlock = document.getElementById("reply-form-block");
        const replyBodyInput = document.getElementById("reply-body-input");
        const replySendBtn = document.getElementById("reply-send-btn");
        const replyCancelBtn = document.getElementById("reply-cancel-btn");
        const replyFilesInput = document.getElementById("reply-files-input");
        const replyFilesList = document.getElementById("reply-files-list");

        if (replyBodyInput) {
            const initialReplyBody = String(savedReplyDraft || "");

            replyBodyInput.value = initialReplyBody;

            if (!state.replyDrafts) {
                state.replyDrafts = new Map();
            }
            if (initialReplyBody) {
                state.replyDrafts.set(realEmailId, initialReplyBody);
            }

            bindReplyInputEvents({
                input: replyBodyInput,
                email,
                deps,
            });
        }

        if (replyFilesInput && replyFilesList) {
            if (!state.replyFiles) {
                state.replyFiles = new Map();
            }
            if (!state.replyFiles.has(realEmailId)) {
                state.replyFiles.set(realEmailId, []);
            }

            const renderReplyFiles = () => {
                const files = state.replyFiles.get(realEmailId) || [];

                replyFilesList.innerHTML = files.length
                    ? files
                        .map(
                            (file, index) => `
                                <div class="reply-file-item">
                                    <div class="reply-file-name" title="${escapeHtml(file.name)}">
                                        ${escapeHtml(file.name)}
                                    </div>
                                    <button
                                        type="button"
                                        class="reply-file-remove-btn"
                                        data-file-index="${index}"
                                        aria-label="Убрать файл ${escapeHtml(file.name)}"
                                        title="Убрать"
                                    >
                                        ×
                                    </button>
                                </div>
                            `,
                        )
                        .join("")
                    : "";
            };

            const removeReplyFileByIndex = (removeIndex) => {
                const files = state.replyFiles.get(realEmailId) || [];
                files.splice(removeIndex, 1);
                state.replyFiles.set(realEmailId, files);
                renderReplyFiles();
                
                updateReplyFilesInput();
            };

            const updateReplyFilesInput = () => {
                const files = state.replyFiles.get(realEmailId) || [];
                const dt = new DataTransfer();
                files.forEach(file => dt.items.add(file));
                replyFilesInput.files = dt.files;
            };

            state._replyFilesHandlers = state._replyFilesHandlers || {};
            state._replyFilesHandlers[realEmailId] = {
                renderReplyFiles,
                updateReplyFilesInput,
                replyFilesInput,
                replyFilesList,
                state,
                realEmailId,
            };
            
            replyFilesInput.addEventListener("click", () => {
                state.isReplyFileDialogOpen = true;
            });

            replyFilesInput.addEventListener("change", (event) => {
                state.isReplyFileDialogOpen = false;

                const newFiles = Array.from(event.target.files || []);
                if (newFiles.length === 0) {
                    return;
                }

                const currentFiles = state.replyFiles.get(realEmailId) || [];
                
                newFiles.forEach(file => {
                    const exists = currentFiles.some(f => f.name === file.name && f.size === file.size);
                    if (!exists) {
                        currentFiles.push(file);
                    }
                });
                
                state.replyFiles.set(realEmailId, currentFiles);
                
                renderReplyFiles();
                updateReplyFilesInput();

                if (state.pendingSilentRefresh && !isReplyInputProtected(state)) {
                    state.pendingSilentRefresh = false;
                    refreshEmailsSilently();
                }
            });

            replyFilesInput.addEventListener("blur", () => {
                setTimeout(() => {
                    state.isReplyFileDialogOpen = false;

                    if (state.pendingSilentRefresh && !isReplyInputProtected(state)) {
                        state.pendingSilentRefresh = false;
                        refreshEmailsSilently();
                    }
                }, 0);
            });

            replyFilesList.addEventListener("click", (event) => {
                const removeBtn = event.target.closest(".reply-file-remove-btn");
                if (!removeBtn) {
                    return;
                }

                const removeIndex = Number(removeBtn.dataset.fileIndex);
                if (Number.isNaN(removeIndex)) {
                    return;
                }

                removeReplyFileByIndex(removeIndex);
            });

            renderReplyFiles();

            const cleanupReplyFiles = () => {
                state.replyFiles.set(realEmailId, []);
                renderReplyFiles();
                updateReplyFilesInput();
            };
        }

        const openReplyForm = async (replyAll) => {
            if (!replyFormBlock || !replyBodyInput) {
                return;
            }

            if (replyToggleBtn) replyToggleBtn.disabled = true;
            if (replyAllToggleBtn) replyAllToggleBtn.disabled = true;

            try {
                if (state.pendingSilentRefresh === true) {
                    state.pendingSilentRefresh = false;
                }

                if (typeof loadReplyDraft !== "function") {
                    throw new Error("Загрузка черновика ответа не подключена");
                }

                const sourceType =
                    String(email.thread_source || email.source_type || "inbox") === "sent"
                        ? "sent"
                        : "inbox";

                const draft = await loadReplyDraft(realEmailId, {
                    sourceType,
                    replyAll,
                });

                const recipients = String(draft?.to || "").trim();
                if (!recipients) {
                    throw new Error("Не удалось определить получателей ответа");
                }

                let nextValue = String(replyBodyInput.value || "");
                const hasSavedDraft = nextValue.trim() !== "";

                if (!hasSavedDraft) {
                    await ensureUserSignature(state);

                    const replyDraftText =
                        typeof window.MailFormatters?.htmlToPlainText === "function"
                            ? window.MailFormatters.htmlToPlainText(draft?.body)
                            : String(draft?.body || "");

                    nextValue = prependSignatureToReplyDraft(
                        replyDraftText,
                        state.userSignature || "",
                    );
                }

                replyBodyInput.value = nextValue;

                if (!state.replyDrafts) {
                    state.replyDrafts = new Map();
                }

                state.replyDrafts.set(realEmailId, nextValue);
                state.replyModes.set(realEmailId, replyAll);
                state.replyRecipients.set(realEmailId, recipients);

                if (replyRecipientsEl) {
                    replyRecipientsEl.textContent = recipients;
                }
                if (replyModeLabel) {
                    replyModeLabel.textContent = replyAll
                        ? "Ответить всем"
                        : "Ответить";
                }

                state.openReplyForms?.add(realEmailId);
                replyFormBlock.hidden = false;

                if (replyToggleBtn) replyToggleBtn.hidden = true;
                if (replyAllToggleBtn) replyAllToggleBtn.hidden = true;

                replyBodyInput.focus();
                replyBodyInput.setSelectionRange(0, 0);
            } catch (error) {
                console.error(error);
                alert(error.message || "Не удалось открыть форму ответа");
            } finally {
                if (replyToggleBtn) replyToggleBtn.disabled = false;
                if (replyAllToggleBtn) replyAllToggleBtn.disabled = false;
            }
        };

        if (replyToggleBtn) {
            replyToggleBtn.addEventListener("click", () => {
                openReplyForm(false);
            });
        }

        if (replyAllToggleBtn) {
            replyAllToggleBtn.addEventListener("click", () => {
                openReplyForm(true);
            });
        }

        if (forwardToggleBtn) {
            forwardToggleBtn.addEventListener("click", async () => {
                if (state.pendingSilentRefresh === true) {
                    state.pendingSilentRefresh = false;
                }

                forwardToggleBtn.disabled = true;

                try {
                    if (typeof window.MailPage?.openForwardCompose !== "function") {
                        throw new Error("Форма пересылки не подключена");
                    }

                    await window.MailPage.openForwardCompose({ emailId: realEmailId });
                } catch (e) {
                    console.error(e);
                    alert(e.message || "Не удалось открыть форму пересылки");
                } finally {
                    forwardToggleBtn.disabled = false;
                }
            });
        }

        if (replyCancelBtn && replyFormBlock && replyBodyInput) {
            replyCancelBtn.addEventListener("click", () => {
                replyFormBlock.hidden = true;
                if (replyToggleBtn) replyToggleBtn.hidden = false;
                replyBodyInput.value = "";
                
                const handlers = state._replyFilesHandlers?.[realEmailId];
                if (handlers) {
                    state.replyFiles.set(realEmailId, []);
                    handlers.renderReplyFiles();
                    handlers.updateReplyFilesInput();
                    handlers.replyFilesInput.value = "";
                    handlers.replyFilesList.innerHTML = "";
                } else {
                    if (replyFilesInput) {
                        state.replyFiles.set(realEmailId, []);
                        const dt = new DataTransfer();
                        replyFilesInput.files = dt.files;
                    }
                    if (replyFilesList) replyFilesList.innerHTML = "";
                }
                
                state.isReplyFileDialogOpen = false;
                state.isReplyInputFocused = false;
                state.isReplyInputComposing = false;
                state.replyDrafts.delete(realEmailId);
                state.openReplyForms?.delete(realEmailId);
                state.replyModes.delete(realEmailId);
                state.replyRecipients.delete(realEmailId);

                if (replyRecipientsEl) replyRecipientsEl.textContent = "";
                if (replyAllToggleBtn) replyAllToggleBtn.hidden = false;
            });
        }

        if (replySendBtn && replyBodyInput) {
            replySendBtn.addEventListener("click", async () => {
                const body = String(replyBodyInput.value || "").trim();

                replyBodyInput.value = body;

                if (!state.replyDrafts) {
                    state.replyDrafts = new Map();
                }
                state.replyDrafts.set(realEmailId, body);

                if (!body) {
                    alert("Введите текст ответа");
                    return;
                }

                replySendBtn.disabled = true;
                if (replyToggleBtn) replyToggleBtn.disabled = true;
                if (replyAllToggleBtn) replyAllToggleBtn.disabled = true;
                if (replyCancelBtn) replyCancelBtn.disabled = true;

                try {
                    const formData = new FormData();
                    formData.append("body", body);
                    formData.append(
                        "reply_all",
                        state.replyModes.get(realEmailId) === true ? "true" : "false",
                    );

                    const files = state.replyFiles.get(realEmailId) || [];
                    for (const file of files) {
                        formData.append("attachments", file, file.name);
                    }
                    
                    const resp = await fetch(`/api/emails/${realEmailId}/reply`, {
                        method: "POST",
                        credentials: "same-origin",
                        body: formData,
                    });

                    if (!resp.ok) {
                        let errorMessage = "Не удалось отправить письмо";
                        try {
                            const data = await resp.json();
                            errorMessage = data.detail || errorMessage;
                        } catch (_) {}
                        throw new Error(errorMessage);
                    }

                    window.MailPage?.showMailToast?.("Письмо отправлено");
                    state.replyDrafts.delete(realEmailId);
                    state.openReplyForms?.delete(realEmailId);
                    state.replyModes.delete(realEmailId);
                    state.replyRecipients.delete(realEmailId);

                    if (replyRecipientsEl) replyRecipientsEl.textContent = "";
                    state.isReplyInputFocused = false;
                    state.isReplyInputComposing = false;
                    replyBodyInput.value = "";

                    const handlers = state._replyFilesHandlers?.[realEmailId];
                    if (handlers) {
                        state.replyFiles.set(realEmailId, []);
                        handlers.renderReplyFiles();
                        handlers.updateReplyFilesInput();
                        handlers.replyFilesInput.value = "";
                        handlers.replyFilesList.innerHTML = "";
                    } else {
                        if (replyFilesInput) {
                            replyFilesInput.value = "";
                            state.replyFiles.set(realEmailId, []);
                            const dt = new DataTransfer();
                            replyFilesInput.files = dt.files;
                        }
                        if (replyFilesList) replyFilesList.innerHTML = "";
                    }

                    state.isReplyFileDialogOpen = false;
                    replyFormBlock.hidden = true;
                    if (replyToggleBtn) replyToggleBtn.hidden = false;
                    if (replyAllToggleBtn) replyAllToggleBtn.hidden = false;
                } catch (e) {
                    console.error(e);
                    alert(e.message || "Не удалось отправить письмо");
                } finally {
                    state.isReplyFileDialogOpen = false;
                    replySendBtn.disabled = false;
                    if (replyToggleBtn) replyToggleBtn.disabled = false;
                    if (replyAllToggleBtn) replyAllToggleBtn.disabled = false;
                    if (replyCancelBtn) replyCancelBtn.disabled = false;
                }
            });
        }

        const actionsToggleBtn = document.getElementById("email-actions-toggle-btn");
        const actionsMenu = document.getElementById("email-actions-menu");
        const markUnreadBtn = document.getElementById("mark-unread-btn");
        const emailCommentBtn = document.getElementById("email-comment-btn");
        const emailCommentIndicatorBtn = document.getElementById("email-comment-indicator-btn");

        if (actionsToggleBtn && actionsMenu) {
            actionsToggleBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                actionsMenu.hidden = !actionsMenu.hidden;
            });

            document.addEventListener("click", (e) => {
                if (
                    !actionsMenu.hidden &&
                    !actionsMenu.contains(e.target) &&
                    e.target !== actionsToggleBtn &&
                    !actionsToggleBtn.contains(e.target)
                ) {
                    actionsMenu.hidden = true;
                }
            });
        }

        if (markUnreadBtn) {
            markUnreadBtn.addEventListener("click", async () => {
                markUnreadBtn.disabled = true;

                try {
                    await closeAndMarkUnread();
                } catch (e) {
                    console.error(e);
                    alert(e.message || "Не удалось пометить письмо непрочитанным");
                    markUnreadBtn.disabled = false;
                }
            });
        }

        if (emailCommentBtn) {
            emailCommentBtn.addEventListener("click", async () => {
                try {
                    actionsMenu.hidden = true;

                    if (typeof commentApi.openCommentEditor !== "function") {
                        throw new Error("Модуль комментариев не подключен");
                    }

                    await commentApi.openCommentEditor(email, {
                        state,
                        renderEmailList,
                        renderEmailCard: (targetEmail) => renderEmailCard(targetEmail, deps),
                    });
                } catch (e) {
                    console.error(e);
                    alert(e.message || "Не удалось открыть комментарий");
                }
            });
        }

        if (emailCommentIndicatorBtn) {
            emailCommentIndicatorBtn.addEventListener("click", async (event) => {
                event.stopPropagation();

                try {
                    if (typeof commentApi.openCommentViewer !== "function") {
                        throw new Error("Модуль комментариев не подключен");
                    }

                    await commentApi.openCommentViewer(email, {
                        state,
                        renderEmailList,
                        renderEmailCard: (targetEmail) => renderEmailCard(targetEmail, deps),
                    });
                } catch (e) {
                    console.error(e);
                    alert(e.message || "Не удалось открыть просмотр комментария");
                }
            });
        }

        const closeTaskBtn = document.getElementById("close-task-btn");
        if (closeTaskBtn) {
            closeTaskBtn.addEventListener("click", async () => {
                closeTaskBtn.disabled = true;

                try {
                    const realEmailId = Number(email.email_id || email.emailid || email.id);

                    const resp = await fetch(`/api/emails/${realEmailId}/archive`, {
                        method: "POST",
                        credentials: "same-origin",
                    });

                    const data = await resp.json().catch(() => ({}));
                    if (!resp.ok) {
                        throw new Error(data.detail || "Не удалось архивировать письмо");
                    }

                    state.emails = state.emails.filter(
                        (item) => (item.email_id || item.id) !== realEmailId,
                    );
                    state.chatStorage.delete(email.id);
                    state.selectedEmailId = null;

                    renderEmailList();

                    state.selectedEmailId = null;

                    const emailView = document.getElementById("emailView");
                    if (emailView) {
                        emailView.innerHTML =
                            state.emails.length === 0
                                ? '<div class="email-placeholder">Письма отсутствуют</div>'
                                : '<div class="email-placeholder">👈 Выберите письмо из списка</div>';
                    }

                } catch (e) {
                    console.error(e);
                    alert(e.message || "Ошибка архивирования");
                    closeTaskBtn.disabled = false;
                }
            });
        }

        const unarchiveTaskBtn = document.getElementById("unarchive-task-btn");
        if (unarchiveTaskBtn) {
            unarchiveTaskBtn.addEventListener("click", async () => {
                unarchiveTaskBtn.disabled = true;

                try {
                    const realEmailId = Number(email.email_id || email.emailid || email.id);

                    const resp = await fetch(`/api/emails/${realEmailId}/unarchive`, {
                        method: "POST",
                        credentials: "same-origin",
                    });

                    const data = await resp.json().catch(() => ({}));
                    if (!resp.ok) {
                        throw new Error(data.detail || "Не удалось вернуть письмо во входящие");
                    }

                    state.emails = state.emails.filter(
                        (item) => (item.email_id || item.id) !== realEmailId,
                    );
                    state.chatStorage.delete(email.id);
                    state.selectedEmailId = null;

                    renderEmailList();

                    const emailView = document.getElementById("emailView");
                    if (emailView) {
                        emailView.innerHTML =
                            state.emails.length === 0
                                ? '<div class="email-placeholder">Письма отсутствуют</div>'
                                : '<div class="email-placeholder">👈 Выберите письмо из списка</div>';
                    }
                } catch (e) {
                    console.error(e);
                    alert(e.message || "Ошибка возврата письма");
                    unarchiveTaskBtn.disabled = false;
                }
            });
        }

        const saveBtn = document.getElementById("decision-save-btn");
        const sel = document.getElementById("decision-select");

        if (sel) {
            sel.addEventListener("focus", () => {
                state.isDecisionSelectFocused = true;
            });

            sel.addEventListener("blur", () => {
                setTimeout(() => {
                    state.isDecisionSelectFocused = false;
                }, 200);
            });

            sel.addEventListener("change", () => {
                state.isDecisionSelectFocused = true;
            });
        }

        if (saveBtn && sel && email.task?.id) {
            saveBtn.onclick = async () => {
                const newVal = sel.value || null;

                if (
                    newVal !== "request" &&
                    newVal !== "calculation" &&
                    newVal !== "question" &&
                    newVal !== "claim"
                ) {
                    alert(
                        "Выберите итоговый класс: «Заявка», «Расчёт», «Вопрос» или «Претензия».",
                    );
                    return;
                }

                const nextStatus =
                    newVal === "question"
                        ? "question"
                        : newVal === "claim"
                            ? "claim"
                            : "ml_classified";

                try {
                    const resp = await fetch(
                        `/api/queue/${email.task.id}/decision`,
                        {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            credentials: "same-origin",
                            body: JSON.stringify({
                                model_decision: newVal,
                                status: nextStatus,
                            }),
                        },
                    );

                    const data = await resp.json().catch(() => ({}));
                    if (!resp.ok) {
                        throw new Error(data.detail || "Ошибка сохранения");
                    }

                    const task = data.task || {};
                    const output = task.output_data || {};

                    email.model_decision =
                        output.model_decision ||
                        email.model_decision ||
                        newVal ||
                        "";
                    email.predicted_class =
                        output.predicted_class ?? email.predicted_class;
                    email.prob_1 = output.prob_1 ?? email.prob_1;

                    if (email.task) {
                        email.task.status = task.status || email.task.status;
                        email.task.assigned_to =
                            task.assigned_to ?? email.task.assigned_to;
                        email.task.output_data = output;
                        email.task.completed_at =
                            task.completed_at || email.task.completed_at;

                        email.taskstatus = email.task.status;
                        email.task_status = email.task.status;
                        email.status = mapTaskStatusToUiStatus(email.task.status);
                    }

                    email.read = false;
            
                    state.unreadCount = (state.unreadCount || 0) + 1;
                    if (typeof updateUnreadCount === 'function') {
                        updateUnreadCount();
                    }

                    try {
                        const realEmailId = Number(email.email_id || email.emailid || email.id);
                        await fetch(`/api/emails/${realEmailId}/read`, {
                            method: "PATCH",
                            headers: {
                                "Content-Type": "application/json",
                            },
                            credentials: "same-origin",
                            body: JSON.stringify({ is_read: false }),
                        });
                    } catch (markError) {
                        console.error("Не удалось пометить письмо непрочитанным:", markError);
                    }

                    renderEmailList();

                    if (typeof closeOpenedEmail === "function") {
                        closeOpenedEmail();
                    }

                } catch (e) {
                    console.error(e);
                    alert(e.message || "Ошибка");
                }
            };
        }

        const saveAttachmentsBtn = document.querySelector(
            ".save-all-attachments-btn",
        );
        if (saveAttachmentsBtn) {
            saveAttachmentsBtn.addEventListener("click", async (e) => {
                e.stopPropagation();
                await downloadEmailAttachments(email, getDisplayDocuments);
            });
        }
    }

    window.MailRenderCard = {
        getDisplayDocuments,
        canCloseTask,
        renderEmailCard,
        canUnarchiveTask,
        isEditingReplyInput,
        isReplyInputProtected,
        bindReplyInputEvents,
        openSentThreadEmailFromInbox,
        openInboxThreadEmailFromInbox,
    };
})();
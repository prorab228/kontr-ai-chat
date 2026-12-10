/**
 * AiChatPanel.js — только DOM и события вкладки «ИИ».
 * Композер повторяет логику чата harness: ввод сверху, мелкие действия и
 * выбор модели снизу. Логика диалога — в AIAssistantManager.
 */
/**
 * Мини-разметка ответов ассистента: **жирный**, `код`, заголовки и таблицы.
 *
 * Роли отвечают списками и таблицами; без этого в чате видны сырые звёздочки
 * и строки с «|». HTML экранируем: текст приходит от модели.
 */

function lowerFirst(text) {
    const value = String(text || '');
    return value ? value.charAt(0).toLowerCase() + value.slice(1) : value;
}

function escapeHtml(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function escapeAttr(text) {
    return escapeHtml(text).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function historyDateLabel(timestamp) {
    const date = new Date(Number(timestamp) || Date.now());
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const diff = Math.round((today - day) / 86400000);
    if (diff === 0) return 'Сегодня';
    if (diff === 1) return 'Вчера';
    return date.toLocaleDateString('ru-RU', {
        day: 'numeric',
        month: 'short',
        ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {})
    });
}

function historyTime(timestamp) {
    const date = new Date(Number(timestamp) || 0);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

/** Инлайн-разметка внутри уже экранированной строки. */
function formatInline(text) {
    return text
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/`([^`\n]+)`/g, '<code>$1</code>');
}

/** Строка-разделитель markdown-таблицы: |---|---| или --- | --- */
function isTableSeparator(line) {
    return /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes('-') && line.includes('|');
}

/** «| a | b |» → ['a', 'b'] */
function splitTableRow(line) {
    let value = line.trim();
    if (value.startsWith('|')) value = value.slice(1);
    if (value.endsWith('|')) value = value.slice(0, -1);
    return value.split('|').map((cell) => cell.trim());
}

/** HTML-таблица из шапки и строк; обёртка даёт горизонтальную прокрутку. */
function renderTable(header, rows) {
    const th = header.map((cell) => `<th>${formatInline(cell)}</th>`).join('');
    const body = rows
        .map((row) => `<tr>${row.map((cell) => `<td>${formatInline(cell)}</td>`).join('')}</tr>`)
        .join('');
    return `<div class="ai-table-wrap"><table class="ai-table">` +
        `<thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** Блок кода: шапка с языком и кнопкой копирования, содержимое без разметки. */
function renderCodeBlock(lang, code) {
    const language = String(lang || '').replace(/[^\w#+.-]/g, '');
    const label = language || 'код';
    const cls = language ? ` class="language-${language}"` : '';
    return `<div class="ai-code-block">` +
        `<div class="ai-code-head">` +
        `<span class="ai-code-lang">${label}</span>` +
        `<button type="button" class="ai-code-copy" data-tooltip-title="Скопировать код">Копировать</button>` +
        `</div>` +
        `<pre><code${cls}>${code}</code></pre>` +
        `</div>`;
}

export function formatAssistantText(text) {
    const lines = escapeHtml(text).split('\n');
    const out = [];

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const trimmed = line.trim();

        // Блок кода: ``` или ~~~, язык необязателен.
        const fence = /^(```|~~~)([\w#+.-]*)\s*$/.exec(trimmed);
        if (fence) {
            const marker = fence[1];
            const code = [];
            let j = i + 1;
            while (j < lines.length && lines[j].trim() !== marker) {
                code.push(lines[j]);
                j += 1;
            }
            out.push(renderCodeBlock(fence[2], code.join('\n')));
            i = j;
            continue;
        }

        // Таблица: строка с «|» и следующая строка-разделитель.
        if (line.includes('|') && isTableSeparator(lines[i + 1] || '')) {
            const header = splitTableRow(line);
            const rows = [];
            let j = i + 2;
            while (j < lines.length && lines[j].trim() && lines[j].includes('|')) {
                rows.push(splitTableRow(lines[j]));
                j += 1;
            }
            out.push(renderTable(header, rows));
            i = j - 1;
            continue;
        }

        const heading = /^#{1,6}\s+(.+)$/.exec(line);
        if (heading) out.push(`<b>${formatInline(heading[1])}</b>`);
        else out.push(formatInline(line));
    }

    return out.join('\n');
}

/** 1250 → 1.3k, 55800000 → 55.8M. */
function formatCompactTokens(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    if (number >= 1e9) return `${(number / 1e9).toFixed(1)}B`;
    if (number >= 1e6) return `${(number / 1e6).toFixed(1)}M`;
    if (number >= 1e3) return `${(number / 1e3).toFixed(1)}k`;
    return String(Math.round(number));
}

function formatTokensPerSecond(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return '—';
    if (number >= 1000) return `${formatCompactTokens(number)} tok/s`;
    return `${number >= 100 ? Math.round(number) : number.toFixed(1)} tok/s`;
}

function formatElapsed(ms) {
    const number = Number(ms);
    if (!Number.isFinite(number) || number < 0) return '—';
    if (number < 1000) return `${Math.round(number)} мс`;
    return `${(number / 1000).toFixed(1)} с`;
}

function formatCachePercent(cached, prompt) {
    const hits = Number(cached);
    const total = Number(prompt);
    if (!Number.isFinite(hits) || !Number.isFinite(total) || total <= 0) return '—';
    const percent = Math.min(100, Math.max(0, hits / total * 100));
    return `${percent.toFixed(1)}%`;
}

function plural(count, one, few, many) {
    const n = Math.abs(Math.round(Number(count) || 0));
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few;
    return many;
}

const CHAT_TEMPLATE = `
    <div class="ai-shell">
        <aside class="ai-history-sidebar" id="aiHistorySidebar" hidden>
            <div class="ai-history-head">
                <span class="ai-history-title">История</span>
                <div class="ai-history-head__actions">
                    <button id="aiHistoryNewBtn" class="ai-icon-btn" type="button"
                            data-tooltip-title="Новый диалог">
                        <i class="fas fa-plus"></i>
                    </button>
                    <button id="aiHistoryMenuBtn" class="ai-icon-btn" type="button"
                            data-tooltip-title="Меню истории">
                        <i class="fas fa-ellipsis-vertical"></i>
                    </button>
                    <button id="aiHistoryCloseBtn" class="ai-icon-btn" type="button"
                            data-tooltip-title="Закрыть историю">
                        <i class="fas fa-times"></i>
                    </button>
                    <div class="ai-model-menu ai-history-menu" id="aiHistoryMenu" hidden>
                        <button id="aiHistorySettingsBtn" class="ai-model-menu__item" type="button">
                            <i class="fas fa-sliders-h"></i>
                            Настройки агента
                        </button>
                        <button id="aiHistoryGroupBtn" class="ai-model-menu__item" type="button" aria-pressed="true">
                            <i id="aiHistoryGroupIcon" class="fas fa-check"></i>
                            <span id="aiHistoryGroupLabel">Все проекты</span>
                        </button>
                        <button id="aiHistoryClearBtn" class="ai-model-menu__item ai-model-menu__settings" type="button">
                            <i class="fas fa-trash-can"></i>
                            <span id="aiHistoryClearLabel">Очистить историю</span>
                        </button>
                    </div>
                </div>
            </div>
            <div class="ai-history-list" id="aiHistoryList"></div>
            <div class="ai-history-foot">
                <div class="ai-history-note">История хранится локально в браузере</div>
            </div>
        </aside>

        <div class="ai-main">
            <div class="ai-chat-history" id="aiChatHistory"></div>

            <div class="ai-composer" id="aiComposer">
                <button id="aiScrollDownBtn" type="button" class="ai-scroll-down" hidden
                        aria-label="К последнему сообщению"
                        data-tooltip-title="К последнему сообщению">
                    <i class="fas fa-arrow-down"></i>
                </button>
                <div class="ai-attachments" id="aiAttachments" style="display: none;"></div>

                <textarea id="aiChatInput"
                          class="ai-composer__input"
                          rows="1"
                          placeholder="Сообщение…"></textarea>

                <div class="ai-composer__bar">
                    <button id="aiHistoryToggleBtn" class="ai-icon-btn" type="button"
                            data-tooltip-title="История" hidden>
                        <i class="fas fa-clock-rotate-left"></i>
                    </button>
                    <button id="aiAttachBtn" class="ai-icon-btn" data-tooltip-title="Прикрепить файл или изображение">
                        <i class="fas fa-paperclip"></i>
                    </button>
                    <button id="aiModelBtn" class="ai-model-pill" data-tooltip-title="Модель">
                        <span id="aiModelLabel">Подключить модель</span>
                        <i class="fas fa-chevron-down"></i>
                    </button>
                    <div class="dropdown" id="aiRoleBar">
                        <button id="aiRoleBtn" class="ai-model-pill dropdown-toggle"
                                style="max-width: none;"
                                data-tooltip-title="Роль ассистента">
                            <i class="fas fa-wrench" id="aiRoleIcon"></i>
                            <span id="aiRoleLabel">Инженер</span>
                            <i class="fas fa-chevron-down"></i>
                        </button>
                        <div class="dropdown-menu" id="aiRoleMenu" style="min-width: 320px; max-width: 360px;"></div>
                    </div>
                    <button id="aiChatSendBtn" class="ai-send-circle" data-tooltip-title="Отправить">
                        <i class="fas fa-arrow-up"></i>
                    </button>
                </div>

                <input type="file" id="aiFileInput" multiple hidden
                       accept="image/*,.txt,.md,.csv,.json,.js,.ts,.py,.html,.css,.xml,.yml,.yaml,.log,.ini,.toml,.sql,.sh,.ps1,.gcode,.dxf">
            </div>

            <div class="ai-usage-bar" id="aiUsageBar" hidden
                 data-tooltip-title="Расход токенов"
                 data-tooltip-panel
                 data-tooltip-delay="150">
                <span class="ai-usage-bar__item">
                    <i class="fas fa-clock"></i>
                    <span id="aiUsagePace">—</span>
                </span>
                <span class="ai-usage-bar__item">
                    <i class="fas fa-database"></i>
                    <span id="aiUsageTokens">—</span>
                </span>
                <span class="ai-usage-bar__item ai-usage-bar__item--end">
                    <i class="fas fa-chart-pie"></i>
                    <span id="aiUsageContext">—</span>
                </span>
            </div>
        </div>
    </div>
`;

export class AiChatPanel {
    constructor(handlers = {}) {
        this.handlers = handlers;

        this.root = handlers.container || document.getElementById('aiContent');
        if (this.root && !this.root.querySelector('.ai-chat-history')) {
            this.root.innerHTML = CHAT_TEMPLATE;
        }
        this._ensureCodeStyles();
        this._ensureHistoryStyles();

        const q = (id) => (this.root ? this.root.querySelector(`#${id}`) : null);
        this.history = q('aiChatHistory');
        this.composer = q('aiComposer');
        this.input = q('aiChatInput');
        this.sendBtn = q('aiChatSendBtn');
        this.attachBtn = q('aiAttachBtn');
        this.fileInput = q('aiFileInput');
        this.modelBtn = q('aiModelBtn');
        this.modelLabel = q('aiModelLabel');
        this.roleBar = q('aiRoleBar');
        this.roleBtn = q('aiRoleBtn');
        this.roleLabel = q('aiRoleLabel');
        this.roleIcon = q('aiRoleIcon');
        this.roleMenu = q('aiRoleMenu');
        this.attachmentsBox = q('aiAttachments');
        this.usageBar = q('aiUsageBar');
        this.usagePace = q('aiUsagePace');
        this.usageTokens = q('aiUsageTokens');
        this.usageContext = q('aiUsageContext');
        this.scrollDownBtn = q('aiScrollDownBtn');
        this.historySidebar = q('aiHistorySidebar');
        this.historyList = q('aiHistoryList');
        this.historyNewBtn = q('aiHistoryNewBtn');
        this.historyMenuBtn = q('aiHistoryMenuBtn');
        this.historyMenu = q('aiHistoryMenu');
        this.historySettingsBtn = q('aiHistorySettingsBtn');
        this.historyGroupBtn = q('aiHistoryGroupBtn');
        this.historyGroupIcon = q('aiHistoryGroupIcon');
        this.historyGroupLabel = q('aiHistoryGroupLabel');
        this.historyCloseBtn = q('aiHistoryCloseBtn');
        this.historyClearBtn = q('aiHistoryClearBtn');
        this.historyClearLabel = q('aiHistoryClearLabel');
        this.historyToggleBtn = q('aiHistoryToggleBtn');

        this._modelMenu = null;
        this._outsideHandler = null;
        this._expandedHistoryNamespaces = new Set();
        this._historyGrouping = false;
        this._roleItems = [];
        this._usageVisible = true;
        this._usageStarted = false;
        // Автопрокрутка включена, пока пользователь сам не ушёл вверх.
        this._stick = true;
        this._transcript = [];
        this._replaying = false;
        this._historyEnabled = false;

        this.available = !!(this.history && this.input && this.sendBtn && this.composer);
    }

    /** Стили блоков кода живут рядом с чатом и подключаются в обоих хостах. */
    _ensureCodeStyles() {
        if (document.getElementById('ai-chat-code-css')) return;
        const link = document.createElement('link');
        link.id = 'ai-chat-code-css';
        link.rel = 'stylesheet';
        link.href = new URL('./chat-code.css', import.meta.url).href;
        document.head.appendChild(link);
    }

    /** Стили истории и общей оболочки чата. */
    _ensureHistoryStyles() {
        if (document.getElementById('ai-chat-history-css')) return;
        const link = document.createElement('link');
        link.id = 'ai-chat-history-css';
        link.rel = 'stylesheet';
        link.href = new URL('./history.css', import.meta.url).href;
        document.head.appendChild(link);
    }

    init() {
        if (!this.available) return;

        // Стандартное поведение: следуем за концом, пока пользователь не ушёл
        // вверх. Проверяем фактическую позицию — колесо, полоса прокрутки и
        // клавиши работают одинаково. 2 px — как в deepseek harness.
        this.history.addEventListener('scroll', () => {
            const h = this.history;
            this._setStick(h.scrollHeight - h.scrollTop - h.clientHeight <= 2);
        }, { passive: true });
        if (this.scrollDownBtn) {
            this.scrollDownBtn.addEventListener('click', () => this.scrollBottom());
        }
        this.history.addEventListener('click', (event) => this._copyCode(event));

        if (this.sendBtn) {
            this.sendBtn.addEventListener('click', () => this.handlers.onSend && this.handlers.onSend());
        }
        if (this.historyNewBtn) {
            this.historyNewBtn.addEventListener('click', () => this.handlers.onNewChat && this.handlers.onNewChat());
        }
        if (this.historySettingsBtn) {
            this.historySettingsBtn.addEventListener('click', () => {
                this.historyMenu.hidden = true;
                this.handlers.onHistorySettings && this.handlers.onHistorySettings();
            });
        }
        if (this.historyGroupBtn) {
            this.historyGroupBtn.addEventListener('click', () => {
                this.historyMenu.hidden = true;
                this.handlers.onHistoryGroupToggle && this.handlers.onHistoryGroupToggle();
            });
        }
        if (this.historyClearBtn) {
            this.historyClearBtn.addEventListener('click', () => {
                this.historyMenu.hidden = true;
                this.handlers.onHistoryClear && this.handlers.onHistoryClear();
            });
        }
        if (this.historyMenuBtn && this.historyMenu) {
            this.historyMenuBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                this.historyMenu.hidden = !this.historyMenu.hidden;
            });
            document.addEventListener('mousedown', (event) => {
                if (!this.historyMenu.hidden
                    && !this.historyMenu.contains(event.target)
                    && !this.historyMenuBtn.contains(event.target)) {
                    this.historyMenu.hidden = true;
                }
            });
        }
        if (this.historyCloseBtn && this.historySidebar) {
            this.historyCloseBtn.addEventListener('click', () => {
                this.historySidebar.hidden = true;
            });
        }
        if (this.historyToggleBtn && this.historySidebar) {
            this.historyToggleBtn.addEventListener('click', () => {
                this.historySidebar.hidden = !this.historySidebar.hidden;
            });
        }
        if (this.historyList) {
            this.historyList.addEventListener('click', (event) => {
                const folderToggle = event.target.closest('[data-history-folder-toggle]');
                if (folderToggle) {
                    event.stopPropagation();
                    const folder = folderToggle.closest('.ai-history-folder');
                    if (!folder) return;
                    const namespace = folderToggle.dataset.historyFolderToggle;
                    const willCollapse = !folder.classList.contains('is-collapsed');
                    folder.classList.toggle('is-collapsed', willCollapse);
                    folderToggle.setAttribute('aria-expanded', String(!willCollapse));
                    const icon = folderToggle.querySelector('.ai-history-folder__chevron');
                    if (icon) {
                        icon.className = `fas fa-chevron-${willCollapse ? 'right' : 'down'} ai-history-folder__chevron`;
                    }
                    if (willCollapse) this._expandedHistoryNamespaces.delete(namespace);
                    else this._expandedHistoryNamespaces.add(namespace);
                    return;
                }
                const remove = event.target.closest('[data-history-delete]');
                if (remove) {
                    event.stopPropagation();
                    if (this.handlers.onHistoryDelete) {
                        this.handlers.onHistoryDelete(
                            remove.dataset.historyDelete,
                            remove.dataset.historyNamespace || undefined
                        );
                    }
                    return;
                }
                const open = event.target.closest('[data-history-id]');
                if (open && this.handlers.onHistoryOpen) {
                    if (this._historyLayout === 'drawer' && this.historySidebar) {
                        this.historySidebar.hidden = true;
                    }
                    this.handlers.onHistoryOpen(
                        open.dataset.historyId,
                        open.dataset.historyNamespace || undefined
                    );
                }
            });
        }
        if (this.modelBtn) {
            this.modelBtn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (this._modelMenu) this.closeModelMenu();
                else this.handlers.onModelMenu && this.handlers.onModelMenu();
            });
        }

        // Вложения: кнопка, вставка из буфера, drag&drop
        if (this.attachBtn && this.fileInput) {
            this.attachBtn.addEventListener('click', () => this.fileInput.click());
            this.fileInput.addEventListener('change', () => {
                const files = [...this.fileInput.files];
                if (files.length) this.handlers.onAttachFiles && this.handlers.onAttachFiles(files);
                this.fileInput.value = '';
            });
        }
        if (this.input) {
            this.input.addEventListener('paste', (event) => {
                const files = [...((event.clipboardData && event.clipboardData.files) || [])];
                if (!files.length) return;
                event.preventDefault();
                this.handlers.onAttachFiles && this.handlers.onAttachFiles(files);
            });
            this.input.addEventListener('input', () => this._autoGrow());
            this.input.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    this.handlers.onSend && this.handlers.onSend();
                }
                if (event.key === 'Escape') {
                    this.closeModelMenu();
                    if (this.historyMenu) this.historyMenu.hidden = true;
                }
            });
        }

        // Ctrl+V, когда фокус не в поле ввода (например, после выделения текста
        // в сообщении): тоже принимаем картинку из буфера.
        document.addEventListener('paste', (event) => {
            if (!this._isVisible()) return;
            if (event.target === this.input) return;
            const files = [...((event.clipboardData && event.clipboardData.files) || [])]
                .filter((file) => file.type && file.type.startsWith('image/'));
            if (!files.length) return;
            event.preventDefault();
            this.handlers.onAttachFiles && this.handlers.onAttachFiles(files);
        });
        if (this.root) {
            const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
            this.root.addEventListener('dragover', (event) => {
                if (!hasFiles(event)) return;
                event.preventDefault();
                this.root.classList.add('ai-drop-target');
            });
            this.root.addEventListener('dragleave', (event) => {
                if (event.target !== this.root) return;
                this.root.classList.remove('ai-drop-target');
            });
            this.root.addEventListener('drop', (event) => {
                if (!hasFiles(event)) return;
                event.preventDefault();
                this.root.classList.remove('ai-drop-target');
                const files = [...(event.dataTransfer.files || [])];
                if (files.length) this.handlers.onAttachFiles && this.handlers.onAttachFiles(files);
            });
        }

        this._autoGrow();
    }

    // ------------------------------------------------------------------
    //  Композер
    // ------------------------------------------------------------------
    _autoGrow() {
        if (!this.input) return;
        this.input.style.height = 'auto';
        this.input.style.height = Math.min(this.input.scrollHeight, 140) + 'px';
    }

    setModelLabel(text, connected) {
        if (!this.modelLabel) return;
        // Без подключённой модели подпись не должна исчезать: пустая пилюля
        // выглядит как сломанная кнопка. Показываем призыв выбрать модель.
        const label = text || (connected ? '' : 'Подключить модель');
        this.modelLabel.textContent = label;
        if (this.modelBtn) {
            this.modelBtn.classList.toggle('ai-model-pill--empty', !connected);
            this.modelBtn.dataset.tooltipTitle = connected ? `Модель: ${label}` : 'Выбрать модель';
        }
    }

    // ------------------------------------------------------------------
    //  Роль (меню — штатный .dropdown, свои стили не нужны)
    // ------------------------------------------------------------------
    renderRoleMenu(roles, onSelect) {
        if (!this.roleMenu) return;
        this.roleMenu.innerHTML = '';
        this._roleItems = [];

        for (const role of roles) {
            const item = document.createElement('a');
            item.href = '#';
            item.className = 'dropdown-tool-btn';
            item.dataset.role = role.id;
            item.title = role.hint + (role.readOnly ? ' · только чтение' : '');

            const icon = document.createElement('i');
            icon.className = `fas ${role.icon}`;

            // Название строкой, описание — мелким шрифтом под ним.
            // Пункт меню остаётся штатным .dropdown-menu a, своих стилей нет.
            const text = document.createElement('span');
            text.style.textAlign = 'left';
            const name = document.createElement('b');
            name.textContent = role.label;
            const hint = document.createElement('span');
            hint.className = "property-hint";
            hint.textContent = role.hint + (role.readOnly ? ' · только чтение' : '');
            text.append(name, document.createElement('br'), hint);

            item.append(icon, text);

            item.addEventListener('click', (event) => {
                event.preventDefault();
                onSelect && onSelect(role.id);
            });

            this.roleMenu.appendChild(item);
            this._roleItems.push(item);
        }
    }

    setRole(role) {
        if (!role) return;
        if (this.roleLabel) this.roleLabel.textContent = role.label;
        if (this.roleIcon) this.roleIcon.className = `fas ${role.icon}`;
        if (this.roleBtn) {
            this.roleBtn.dataset.tooltipTitle = role.readOnly
                ? `${role.label}: только чтение — сцену не меняет`
                : `${role.label}: ${role.hint}`;
        }
        for (const item of this._roleItems) {
            item.classList.toggle('active', item.dataset.role === role.id);
        }
        if (this.input && role.placeholder) this.input.placeholder = role.placeholder;
    }

    /**
     * Запрос разрешения на изменяющий вызов (роли Учитель и Аналитик).
     * Карточка остаётся в истории с ответом; промис резолвится true/false.
     */
    confirmAction({ roleLabel, actionText, toolName, toolTitle, args }) {
        return new Promise((resolve) => {
            if (!this.history) { resolve(false); return; }

            const card = document.createElement('div');
            card.className = 'ai-message ai-message-assistant';
            card.dataset.confirm = '1';

            const title = document.createElement('div');
            title.textContent = `${roleLabel} ${actionText || 'хочет выполнить действие.'}`;

            const detail = document.createElement('div');
            detail.className = 'property-hint';
            let preview = '';
            try { preview = JSON.stringify(args); } catch (_) { preview = ''; }
            const human = toolTitle || toolName;
            const shortPreview = preview.length > 180 ? preview.slice(0, 180) + '…' : preview;
            detail.textContent = `${human} · ${toolName}${shortPreview ? ' · ' + shortPreview : ''}`;

            const row = document.createElement('div');
            const allow = document.createElement('button');
            allow.type = 'button';
            allow.className = 'btn-primary btn-small';
            allow.textContent = 'Разрешить';
            allow.dataset.answer = 'allow';

            const deny = document.createElement('button');
            deny.type = 'button';
            deny.className = 'btn-secondary btn-small';
            deny.textContent = 'Отклонить';
            deny.dataset.answer = 'deny';

            const state = document.createElement('span');
            state.className = 'property-hint';

            row.append(allow, document.createTextNode(' '), deny);
            card.append(title, detail, row, state);
            this.history.appendChild(card);
            this.scrollBottom();

            let done = false;
            const finish = (ok) => {
                if (done) return;
                done = true;
                allow.disabled = true;
                deny.disabled = true;
                state.textContent = ok ? ' — разрешено' : ' — отклонено';
                resolve(ok);
            };
            allow.addEventListener('click', () => finish(true));
            deny.addEventListener('click', () => finish(false));
            // Не ждём вечно: через 3 минуты считаем отказом.
            setTimeout(() => finish(false), 3 * 60 * 1000);
        });
    }

    setBusy(busy) {
        [this.attachBtn, this.modelBtn, this.roleBtn]
            .forEach((element) => { if (element) element.disabled = busy; });

        if (this.sendBtn) {
            this.sendBtn.disabled = false; // во время работы кнопка работает как «Стоп»
            if (busy) {
                this.sendBtn.innerHTML = '<i class="fas fa-stop"></i>';
                this.sendBtn.classList.add('btn-stop');
                this.sendBtn.dataset.tooltipTitle = 'Остановить';
            } else {
                this.sendBtn.innerHTML = '<i class="fas fa-arrow-up"></i>';
                this.sendBtn.classList.remove('btn-stop');
                this.sendBtn.dataset.tooltipTitle = 'Отправить';
            }
        }
    }

    // ------------------------------------------------------------------
    //  Меню моделей
    // ------------------------------------------------------------------
    openModelMenu({ entries, current, onSelect, onSettings }) {
        this.closeModelMenu();
        if (!this.composer) return;

        const menu = document.createElement('div');
        menu.className = 'ai-model-menu';

        if (!entries.length) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'ai-model-menu__item ai-model-menu__settings';
            item.textContent = 'Подключить модель…';
            item.addEventListener('click', () => {
                this.closeModelMenu();
                onSettings && onSettings();
            });
            menu.appendChild(item);
        } else {
            let lastProvider = null;
            for (const entry of entries) {
                if (entry.providerId !== lastProvider) {
                    const group = document.createElement('div');
                    group.className = 'ai-model-menu__group';
                    group.textContent = entry.providerLabel;
                    menu.appendChild(group);
                    lastProvider = entry.providerId;
                }

                const item = document.createElement('button');
                item.type = 'button';
                item.className = 'ai-model-menu__item';
                if (entry.providerId === current.providerId && entry.model === current.model) {
                    item.classList.add('ai-model-menu__item--active');
                }
                item.title = entry.model;

                const name = document.createElement('span');
                name.textContent = entry.label || entry.model;
                item.appendChild(name);

                item.addEventListener('click', () => {
                    this.closeModelMenu();
                    onSelect && onSelect(entry.providerId, entry.model);
                });
                menu.appendChild(item);
            }

            const settingsItem = document.createElement('button');
            settingsItem.type = 'button';
            settingsItem.className = 'ai-model-menu__item ai-model-menu__settings';
            settingsItem.textContent = 'Настроить модели и ключи…';
            settingsItem.addEventListener('click', () => {
                this.closeModelMenu();
                onSettings && onSettings();
            });
            menu.appendChild(settingsItem);
        }

        this.composer.appendChild(menu);
        this._modelMenu = menu;

        this._outsideHandler = (event) => {
            if (!menu.contains(event.target) && !this.modelBtn.contains(event.target)) {
                this.closeModelMenu();
            }
        };
        setTimeout(() => document.addEventListener('mousedown', this._outsideHandler), 0);
    }

    closeModelMenu() {
        if (this._outsideHandler) {
            document.removeEventListener('mousedown', this._outsideHandler);
            this._outsideHandler = null;
        }
        if (this._modelMenu) {
            this._modelMenu.remove();
            this._modelMenu = null;
        }
    }

    // ------------------------------------------------------------------
    //  Вложения
    // ------------------------------------------------------------------
    setAttachments(list) {
        if (!this.attachmentsBox) return;

        if (!list || !list.length) {
            this.attachmentsBox.innerHTML = '';
            this.attachmentsBox.style.display = 'none';
            return;
        }

        this.attachmentsBox.style.display = 'flex';
        this.attachmentsBox.innerHTML = list.map((item) => {
            const preview = item.kind === 'image'
                ? `<img src="${item.preview || item.dataUrl}" alt="">`
                : '<i class="fas fa-file-lines"></i>';
            return `<span class="ai-attachment" data-id="${item.id}" title="${item.name}">
                        ${preview}
                        <span class="ai-attachment__name">${item.name}</span>
                        <span class="ai-attachment__x" data-remove="${item.id}" title="Убрать">×</span>
                    </span>`;
        }).join('');

        this.attachmentsBox.querySelectorAll('[data-remove]').forEach((button) => {
            button.addEventListener('click', (event) => {
                event.stopPropagation();
                this.handlers.onRemoveAttachment && this.handlers.onRemoveAttachment(button.dataset.remove);
            });
        });
    }

    // ------------------------------------------------------------------
    //  Ввод
    // ------------------------------------------------------------------
    getInputValue() {
        return this.input ? this.input.value : '';
    }

    clearInput() {
        if (this.input) this.input.value = '';
        this._autoGrow();
    }

    focusInput() {
        if (this.input) this.input.focus();
    }

    /** Копирование содержимого блока кода; при отказе clipboard — выделение. */
    _copyCode(event) {
        const button = event.target.closest && event.target.closest('.ai-code-copy');
        if (!button) return;
        const block = button.closest('.ai-code-block');
        const code = block && block.querySelector('code');
        if (!code) return;

        const text = code.textContent || '';
        const done = () => {
            button.textContent = 'Скопировано';
            clearTimeout(button._copyTimer);
            button._copyTimer = setTimeout(() => {
                button.textContent = 'Копировать';
            }, 1200);
        };
        const fallback = () => {
            try {
                const range = document.createRange();
                range.selectNodeContents(code);
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
                document.execCommand('copy');
                selection.removeAllRanges();
                done();
            } catch (_) { /* ignore */ }
        };

        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done).catch(fallback);
        } else {
            fallback();
        }
    }

    // ------------------------------------------------------------------
    //  Индикатор «думает»
    // ------------------------------------------------------------------
    showThinking() {
        this.hideThinking();
        if (!this.history) return;

        const div = document.createElement('div');
        div.className = 'ai-message ai-message-assistant ai-thinking';
        div.setAttribute('aria-label', 'Ассистент думает');
        div.innerHTML = '<span></span><span></span><span></span>';
        this.history.appendChild(div);
        this.scrollBottom({ onlyIfNear: true });
        this._thinkingEl = div;
    }

    hideThinking() {
        if (this._thinkingEl) {
            this._thinkingEl.remove();
            this._thinkingEl = null;
        }
    }

    // ------------------------------------------------------------------
    //  Сообщения
    // ------------------------------------------------------------------
    startStreamMessage() {
        const div = document.createElement('div');
        div.className = 'ai-message ai-message-assistant';
        this.history.appendChild(div);
        this.scrollBottom({ onlyIfNear: true });

        let text = '';
        let reasoningText = '';
        let textDirty = false;
        let reasoningDirty = false;
        let frameId = 0;
        const panel = this;

        // Порядок в блоке: рассуждения (скрыты) → ссылка «Показать рассуждения» →
        // текст шага. Отдельного узла под «Выполняю команду …» нет: он пишется
        // в тот же answerEl, что и обычный ответ.
        const reasoningEl = document.createElement('div');
        reasoningEl.className = 'property-hint';
        reasoningEl.hidden = true;

        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'property-hint';
        // display управляем вручную: инлайн-стиль перебивает атрибут hidden,
        // поэтому кнопка иначе висела бы даже там, где рассуждений не было.
        toggle.style.cssText = 'border:0;background:none;padding:0;cursor:pointer;text-decoration:underline;display:none;';
        toggle.textContent = 'Показать рассуждения';
        toggle.addEventListener('click', () => {
            const wasHidden = reasoningEl.hidden;
            reasoningEl.hidden = !wasHidden;
            toggle.textContent = wasHidden ? 'Скрыть рассуждения' : 'Показать рассуждения';
        });

        const answerEl = document.createElement('div');
        answerEl.className = 'ai-message-text';

        div.appendChild(reasoningEl);
        div.appendChild(toggle);
        div.appendChild(answerEl);

        const collapseReasoning = () => {
            if (!reasoningText) return; // нечего показывать — кнопку не выводим вовсе
            reasoningEl.hidden = true;
            toggle.style.display = 'block';
            toggle.textContent = 'Показать рассуждения';
        };

        // Один разбор DOM на кадр вместо textContent + scrollBottom() на
        // каждый чанк: scrollBottom читает scrollHeight и форсит layout,
        // из-за чего длинный чат подвисал на каждом токене.
        const flush = () => {
            frameId = 0;
            if (reasoningDirty) {
                reasoningDirty = false;
                reasoningEl.textContent = reasoningText;
                if (!text) reasoningEl.hidden = false;
            }
            if (textDirty) {
                textDirty = false;
                answerEl.textContent = text;
                collapseReasoning();
            }
            panel.scrollBottom({ onlyIfNear: true });
        };

        const schedule = () => {
            if (!frameId) frameId = requestAnimationFrame(flush);
        };

        return {
            push(chunk) {
                text += chunk;
                textDirty = true;
                schedule();
            },
            pushReasoning(chunk) {
                reasoningText += chunk;
                reasoningDirty = true;
                schedule();
            },
            get reasoning() {
                return reasoningText;
            },
            finish(finalText, options = {}) {
                if (frameId) {
                    cancelAnimationFrame(frameId);
                    frameId = 0;
                }
                if (reasoningDirty) reasoningEl.textContent = reasoningText;
                reasoningDirty = false;
                textDirty = false;
                const tools = Array.isArray(options.tools) ? options.tools : [];
                const entries = tools
                    .map(item => typeof item === 'string'
                        ? { name: item, title: item }
                        : { name: item?.name || '', title: item?.title || item?.name || '' })
                    .filter(item => item.name);
                const unique = entries.filter(
                    (item, index) => entries.findIndex(other => other.name === item.name) === index
                );
                const labels = unique.map(item => lowerFirst(item.title));
                const command = labels.length === 0 ? ''
                    : `${labels.join(', ')}`;

                const value = finalText === undefined ? text : finalText;
                collapseReasoning();
                if (value) answerEl.innerHTML = formatAssistantText(value);
                else if (command) {
                    answerEl.innerHTML = `<strong>${escapeHtml(command)}</strong>`;
                    // Технические имена — в подсказке при наведении.
                    answerEl.title = unique.map(item => item.name).join(', ');
                } else if (!reasoningText) answerEl.textContent = '(пустой ответ)';
                if (!panel._replaying) {
                    panel._transcript.push({
                        role: 'assistant',
                        text: value || command || '(пустой ответ)',
                        reasoning: reasoningText
                    });
                }
                panel.scrollBottom({ onlyIfNear: true });
                return div;
            }
        };
    }

    scrollBottom(options = {}) {
        const history = this.history;
        if (!history) return;
        if (options.onlyIfNear && !this._stick) return;
        history.scrollTop = history.scrollHeight;
        this._setStick(true);
    }

    /** Единственная точка изменения режима: флаг и видимость кнопки «вниз». */
    _setStick(stick) {
        this._stick = stick !== false;
        if (this.scrollDownBtn) this.scrollDownBtn.hidden = this._stick;
    }

    showWelcome({ providerLabel, model, note }) {
        if (!this.history) return;
        this._transcript = [];
        const title = model || '';
        const subtitle = providerLabel ? `Провайдер: <b>${providerLabel}</b>` : '';
        this.history.innerHTML = `
            <div class="ai-chat-welcome">
                <div class="ai-logo">AI</div>
                ${title ? `<p>${title}</p>` : ''}
                ${subtitle ? `<p class="property-hint" style="margin-top: 4px;">${subtitle}</p>` : ''}
                <p class="property-hint" style="margin-top: 6px;">
                    ${note || 'Спросите о сцене или попросите создать деталь'}
                </p>
            </div>`;
        this._setStick(true);
        this.scrollBottom();
    }

    removeWelcome() {
        const welcome = this.history && this.history.querySelector('.ai-chat-welcome');
        if (welcome) welcome.remove();
    }

    clearHistory() {
        if (this.history) this.history.innerHTML = '';
        this._transcript = [];
        this._setStick(true);
    }

    /** Включить/выключить историю и её кнопку. */
    setHistoryEnabled(enabled, layout = 'sidebar') {
        this._historyEnabled = !!enabled;
        this._historyLayout = layout;
        const shell = this.root ? this.root.querySelector('.ai-shell') : null;
        if (shell) shell.classList.toggle('is-history-drawer', layout === 'drawer');
        if (this.historySidebar) this.historySidebar.hidden = !this._historyEnabled || layout === 'drawer';
        if (this.historyToggleBtn) this.historyToggleBtn.hidden = !this._historyEnabled;
    }

    setHistoryGrouping(enabled) {
        this._historyGrouping = !!enabled;
        if (this.historyGroupBtn) {
            this.historyGroupBtn.setAttribute('aria-pressed', String(!!enabled));
        }
        if (this.historyGroupIcon) {
            this.historyGroupIcon.className = enabled ? 'fas fa-check' : 'fas fa-layer-group';
        }
        if (this.historyGroupLabel) {
            this.historyGroupLabel.textContent = 'Все проекты';
        }
        if (this.historyClearLabel) {
            this.historyClearLabel.textContent = enabled
                ? 'Очистить всю историю'
                : 'Очистить историю';
        }
    }

    /** Список диалогов в левой панели. */
    renderHistoryList(items = [], currentId = null, options = {}) {
        if (!this.historyList) return;
        if (!items.length) {
            this.historyList.innerHTML = '<div class="ai-history-empty">Пока нет диалогов</div>';
            return;
        }

        const {
            groupByNamespace = false,
            currentNamespace = null,
            currentProjectName = ''
        } = options;

        if (!groupByNamespace) {
            this.historyList.innerHTML = this._renderHistoryGroups(items, currentId, currentNamespace);
            return;
        }

        const byNamespace = new Map();
        for (const item of items) {
            const namespace = item.namespace || '';
            if (!byNamespace.has(namespace)) byNamespace.set(namespace, []);
            byNamespace.get(namespace).push(item);
        }
        const groups = [...byNamespace.entries()].sort((a, b) => {
            if (a[0] === currentNamespace) return -1;
            if (b[0] === currentNamespace) return 1;
            return (b[1][0]?.updatedAt || 0) - (a[1][0]?.updatedAt || 0);
        });

        this.historyList.innerHTML = groups.map(([namespace, list]) => {
            const label = namespace === currentNamespace && currentProjectName
                ? currentProjectName
                : (list[0].projectName || this._historyNamespaceLabel(namespace));
            const collapsed = !this._expandedHistoryNamespaces.has(namespace);
            return `
                <div class="ai-history-folder${collapsed ? ' is-collapsed' : ''}">
                    <button type="button" class="ai-history-folder__toggle"
                            data-history-folder-toggle="${escapeAttr(namespace)}"
                            aria-expanded="${collapsed ? 'false' : 'true'}">
                        <i class="fas fa-chevron-${collapsed ? 'right' : 'down'} ai-history-folder__chevron"></i>
                        <span class="ai-history-folder__name">${escapeHtml(label)}</span>
                        <span class="ai-history-folder__count">${list.length}</span>
                    </button>
                    <div class="ai-history-folder__items">
                        ${this._renderHistoryGroups(list, currentId, currentNamespace)}
                    </div>
                </div>
            `;
        }).join('');
    }

    _renderHistoryGroups(items, currentId, currentNamespace) {
        const groups = new Map();
        for (const item of items) {
            const label = historyDateLabel(item.updatedAt);
            if (!groups.has(label)) groups.set(label, []);
            groups.get(label).push(item);
        }

        return [...groups.entries()].map(([label, list]) => `
            <div class="ai-history-group">
                <div class="ai-history-group__label">${escapeHtml(label)}</div>
                ${list.map((item) => {
                    const active = item.id === currentId
                        && (!currentNamespace || item.namespace === currentNamespace)
                        ? ' is-active'
                        : '';
                    const count = Number(item.messageCount) || 0;
                    const time = historyTime(item.updatedAt);
                    return `
                        <div class="ai-history-item${active}">
                            <button type="button" class="ai-history-open"
                                    data-history-id="${escapeAttr(item.id)}"
                                    data-history-namespace="${escapeAttr(item.namespace || '')}">
                                <span class="ai-history-item__title">${escapeHtml(item.title || 'Новый диалог')}</span>
                                <span class="ai-history-item__meta">${count} ${plural(count, 'сообщение', 'сообщения', 'сообщений')}${time ? ` · ${time}` : ''}</span>
                            </button>
                            <button type="button" class="ai-history-delete"
                                    data-history-delete="${escapeAttr(item.id)}"
                                    data-history-namespace="${escapeAttr(item.namespace || '')}"
                                    data-tooltip-title="Удалить диалог">
                                <i class="fas fa-trash"></i>
                            </button>
                        </div>
                    `;
                }).join('')}
            </div>
        `).join('');
    }

    _historyNamespaceLabel(namespace) {
        const key = String(namespace || '').replace(/^project:/, '');
        if (!key || key === 'default') return 'Без проекта';
        return `Проект ${key.length > 8 ? `${key.slice(0, 8)}…` : key}`;
    }

    getTranscript() {
        return this._transcript.map((item) => ({ ...item }));
    }

    /** Восстановить видимую переписку без обращения к API. */
    renderTranscript(entries = []) {
        this._replaying = true;
        this.clearHistory();
        for (const entry of entries) {
            if (!entry) continue;
            if (entry.role === 'assistant') {
                const bubble = this.startStreamMessage();
                if (entry.reasoning) bubble.pushReasoning(entry.reasoning);
                bubble.finish(entry.text || '');
            } else if (entry.role === 'error') {
                this.addMessage('error', entry.text || '');
            } else {
                this.addMessage('user', entry.text || '');
            }
        }
        this._replaying = false;
        this._transcript = entries.map((entry) => ({
            role: entry.role || 'user',
            text: entry.text || '',
            reasoning: entry.reasoning || ''
        }));
        this.scrollBottom();
    }

    /** Показывать ли строку расхода (галка в настройках). */
    setUsageVisible(visible) {
        this._usageVisible = visible !== false;
        if (!this.usageBar) return;
        this.usageBar.hidden = !this._usageVisible || !this._usageStarted;
    }

    /** Новый чат — счётчики начинаются с нуля. */
    resetUsage() {
        this._usageStarted = false;
        if (this.usagePace) this.usagePace.textContent = '—';
        if (this.usageTokens) this.usageTokens.textContent = '—';
        if (this.usageContext) this.usageContext.textContent = '—';
        if (this.usageBar) {
            this.usageBar.hidden = true;
            this.usageBar.dataset.tooltipDescription = '';
        }
    }

    /**
     * Обновить строку расхода. stats — накопитель AIAssistantManager,
     * meta — подпись модели и число сообщений для подробностей.
     */
    updateUsage(stats = {}, meta = {}) {
        if (!this.usageBar) return;
        const started = !!stats && stats.steps > 0;
        this._usageStarted = started;
        this.usageBar.hidden = !this._usageVisible || !started;
        if (!started) return;

        const turns = stats.turns || 0;
        const steps = stats.steps || 0;
        const known = !!stats.known;
        const cachePct = known && stats.cacheKnown
            ? formatCachePercent(stats.cachedTokens, stats.promptTokens)
            : null;
        const last = stats.last;
        const contextTokens = last?.known ? last.prompt : null;

        if (this.usagePace) {
            this.usagePace.textContent = `${turns}/${steps}`;
        }
        if (this.usageTokens) {
            const tokens = known ? formatCompactTokens(stats.totalTokens) : '—';
            this.usageTokens.textContent = cachePct ? `${tokens} · ${cachePct}` : tokens;
        }
        if (this.usageContext) {
            this.usageContext.textContent = contextTokens !== null
                ? `ctx ${formatCompactTokens(contextTokens)}`
                : 'ctx —';
        }

        this._updateUsageTooltip(stats, meta);
    }

    /** Подробности — в общий TooltipManager через data-tooltip-description. */
    _updateUsageTooltip(stats, meta) {
        if (!this.usageBar) return;
        const rows = [];
        const add = (label, value) => {
            if (!value) return;
            rows.push(
                `<span class="custom-tooltip__row">` +
                `<span>${escapeHtml(label)}</span>` +
                `<span>${escapeHtml(value)}</span>` +
                `</span>`
            );
        };

        if (meta.modelLabel) add('Модель', meta.modelLabel);

        const last = stats.last;
        const contextTokens = last?.known ? formatCompactTokens(last.prompt) : '—';
        const lastRate = last?.known && last.elapsedMs > 0 && last.completion > 0
            ? last.completion / (last.elapsedMs / 1000)
            : null;

        if (last?.known) {
            add('Последний запрос',
                `${formatCompactTokens(last.prompt)} вход · ` +
                `${formatCompactTokens(last.completion)} выход · ` +
                `${formatElapsed(last.elapsedMs)}`);
            add('Из кэша',
                (last.hasCache
                    ? `${formatCompactTokens(last.cached)} (${formatCachePercent(last.cached, last.prompt)})`
                    : 'провайдер не сообщил') +
                (lastRate ? ` · ${formatTokensPerSecond(lastRate)}` : ''));
        } else if (last) {
            add('Последний запрос', `usage не получен · ${formatElapsed(last.elapsedMs)}`);
        }

        add('За сессию',
            `${stats.turns || 0} ${plural(stats.turns, 'ход', 'хода', 'ходов')} · ` +
            `${stats.steps || 0} ${plural(stats.steps, 'шаг', 'шага', 'шагов')}`);

        if (stats.known) {
            add('Вход / выход',
                `${formatCompactTokens(stats.promptTokens)} / ${formatCompactTokens(stats.completionTokens)}`);
            if (stats.cacheKnown) {
                add('Кэш за сессию',
                    `${formatCompactTokens(stats.cachedTokens)} (${formatCachePercent(stats.cachedTokens, stats.promptTokens)})`);
                add('Новых токенов',
                    formatCompactTokens(Math.max(0, stats.promptTokens - stats.cachedTokens)));
            }
            add('Всего', `${formatCompactTokens(stats.totalTokens)} · контекст ${contextTokens}`);
        }

        if (meta.messages) add('Сообщений в истории', String(meta.messages));
        if (!stats.known) {
            rows.push('<span class="custom-tooltip__note">Провайдер не сообщает usage — показаны только ходы, шаги и время.</span>');
        }

        this.usageBar.dataset.tooltipDescription = rows.join('');
    }

    _isVisible() {
        return !!(this.root
            && (this.root.classList.contains('active') || this.root.offsetParent !== null));
    }

    addMessage(role, text, options = {}) {
        if (!this.history) return;
        const div = document.createElement('div');
        const roleClass = {
            user: 'ai-message-user',
            assistant: 'ai-message-assistant',
            error: 'ai-message-error'
        }[role] || 'ai-message-assistant';

        div.className = `ai-message ${roleClass}`;
        if (role === 'assistant') div.innerHTML = formatAssistantText(text);
        else div.textContent = text;

        const images = Array.isArray(options.images) ? options.images : [];
        if (images.length) {
            const box = document.createElement('div');
            box.className = 'ai-message-images';
            const sources = images
                .map((image) => image.preview || image.dataUrl || '')
                .filter(Boolean);

            for (const image of images) {
                const img = document.createElement('img');
                img.src = image.preview || image.dataUrl || '';
                img.alt = image.name || 'изображение';
                img.loading = 'lazy';
                img.title = 'Открыть крупнее';
                img.style.cursor = 'zoom-in';
                // Просмотр отдаём хосту; в standalone — новая вкладка.
                img.addEventListener('click', () => {
                    const payload = {
                        title: image.title || image.name || 'Изображение',
                        images: sources,
                        note: sources.length > 1 ? `${sources.length} изображения` : ''
                    };
                    if (this.handlers.onImageClick) {
                        this.handlers.onImageClick(payload);
                        return;
                    }
                    try {
                        window.open(image.preview || image.dataUrl || '', '_blank', 'noopener');
                    } catch (_) { /* ignore */ }
                });
                box.appendChild(img);
            }
            div.appendChild(box);
        }

        this.history.appendChild(div);
        if (!this._replaying) {
            this._transcript.push({
                role,
                text: String(text || '')
            });
        }
        // Своё сообщение пользователя всегда уводит вниз; ответы и ошибки
        // не дёргают, если он явно ушёл читать выше.
        this.scrollBottom({ onlyIfNear: role !== 'user' });
        return div;
    }
}

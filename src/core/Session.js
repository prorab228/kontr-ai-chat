/**
 * Session.js — контроллер ИИ-чата.
 *
 * Что здесь: состояние провайдера/модели, вложения, цикл «модель → инструменты →
 * модель», стриминг, защита от зацикливания и остановка пользователем.
 * Транспорт и адаптеры — в providers/AiClient.js, разметка — ui/ChatPanel.js,
 * настройки — ui/SettingsModal.js.
 */

import { AiClient } from '../providers/AiClient.js';
import { systemPromptFor, getRole, DEFAULT_ROLE, ROLES } from './roles.js';
import { AiChatPanel } from '../ui/ChatPanel.js';
import { AiSettingsModal } from '../ui/SettingsModal.js';
import { loadAiSettings } from '../providers/settings.js';
import { COMPACT_TOOL, COMPACT_TOOL_NAME, COMPACT_NUDGE_PREFIX, compactMessages, shouldNudgeCompact } from './compaction.js';
import { IndexedDBStore } from '../history/IndexedDBStore.js';
import { createHistoryId, titleFromTranscript, cloneMessagesForHistory, HISTORY_VERSION } from '../history/conversation.js';

const MAX_ITER = 300;               // шагов на один ход
const MAX_IDENTICAL_CALLS = 4;      // один и тот же вызов подряд — считаем зацикливанием

const MAX_ATTACHMENTS = 5;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_TEXT_CHARS = 100_000;
const MAX_IMAGE_SIDE = 1400;

/** Пустой накопитель usage за сессию. */
function emptyUsageStats() {
    return {
        turns: 0,
        steps: 0,
        known: false,
        cacheKnown: false,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        cachedTokens: 0,
        last: null
    };
}

function usageNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
}

/**
 * Нормализует usage разных провайдеров к общему виду.
 *
 * Важно: провайдеры считают кэш по-разному.
 *  • OpenAI/DeepSeek: prompt_tokens уже включает кэшированные токены,
 *    cached_tokens/prompt_cache_hit_tokens — подмножество;
 *  • GigaChat: prompt_tokens — только НОВЫЕ токены, а кэш приходит
 *    в prompt_tokens_details.cached_tokens (или precached_prompt_tokens);
 *    поэтому общий вход = prompt + cached;
 *  • Anthropic-совместимые: cache_read_input_tokens тоже отдельно.
 *
 * В итоге prompt — это весь вход (новые + кэш), total — вход + выход.
 * Чего провайдер не сообщил — не выдумываем.
 */
function normalizeUsage(usage, providerId = '') {
    if (!usage || typeof usage !== 'object') return null;

    const promptRaw = usageNumber(usage.prompt_tokens ?? usage.input_tokens);
    const completion = usageNumber(usage.completion_tokens ?? usage.output_tokens);
    if (promptRaw === null && completion === null && usageNumber(usage.total_tokens) === null) {
        return null;
    }

    const details = usage.prompt_tokens_details || {};
    const precached = usageNumber(usage.precached_prompt_tokens);
    const cacheRead = usageNumber(usage.cache_read_input_tokens);
    const cached = usageNumber(details.cached_tokens)
        ?? usageNumber(usage.cached_tokens)
        ?? usageNumber(usage.prompt_cache_hit_tokens)
        ?? cacheRead
        ?? precached;

    // GigaChat: prompt_tokens — новые токены, кэш отдельно, даже если он лежит
    // в prompt_tokens_details.cached_tokens (у OpenAI там подмножество).
    const cacheSeparate = providerId === 'gigachat'
        || precached !== null
        || cacheRead !== null;
    const promptTokens = (promptRaw ?? 0) + (cacheSeparate ? (cached ?? 0) : 0);
    const completionTokens = completion ?? 0;

    return {
        prompt: promptTokens,
        completion: completionTokens,
        total: promptTokens + completionTokens,
        cached: cached ?? 0,
        hasCache: cached !== null
    };
}

const TEXT_EXTENSIONS = new Set([
    'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'js', 'mjs', 'ts', 'py', 'html', 'htm',
    'css', 'xml', 'yml', 'yaml', 'log', 'ini', 'toml', 'sql', 'sh', 'ps1', 'gcode', 'nc', 'dxf'
]);

const LAST_PROVIDER_KEY = 'ai_provider';
const LAST_MODEL_KEY = 'ai_model';
const ROLE_KEY = 'ai_role';

export class ChatSession {
    constructor(host = {}) {
        this.editor = host;
        this.client = new AiClient({ providers: host.providers });

        // API КонтрCAD: токен берём у AuthService, при 401 обновляем и повторяем.
        this.client.setTokenProvider(async (force) => {
            const auth = host.accountManager && host.accountManager.auth;
            if (!auth) return null;
            if (force && typeof auth.refreshAccessToken === 'function') {
                await auth.refreshAccessToken();
            } else if (typeof auth.ensureFreshToken === 'function') {
                await auth.ensureFreshToken();
            }
            return auth.token || null;
        });

        // История — в OpenAI-формате, единая для всех провайдеров.
        this.messages = [];
        this.attachments = [];
        this._attachmentSeq = 0;
        this._sending = false;
        this._stopRequested = false;
        this._runId = 0;
        this._idleWaiters = [];
        // История диалогов (IndexedDB по умолчанию; хост может дать свой store).
        this.historyEnabled = host.history !== false && !!host.history;
        this.historyNamespace = (host.history && typeof host.history === 'object' && host.history.namespace)
            || 'default';
        this.historyLayout = (host.history && typeof host.history === 'object' && host.history.layout)
            || 'sidebar';
        this.historyProjectName = (host.history && typeof host.history === 'object' && host.history.projectName)
            || '';
        this.historyProjectUid = (host.history && typeof host.history === 'object' && host.history.projectUid)
            || null;
        this.historyGroupByNamespace = (host.history && typeof host.history === 'object' && host.history.groupByNamespace === true);
        this.historyOnOpenNamespace = (host.history && typeof host.history === 'object' && host.history.onOpenNamespace)
            || null;
        this.historyStore = (host.history && typeof host.history === 'object' && host.history.store) || null;
        this.historyId = null;
        this.historyCreatedAt = null;
        this.historyUpdatedAt = null;
        this._historyReady = null;
        this._savingHistory = null;
        // Телеметрия usage за сессию.
        this.usage = emptyUsageStats();
        // Одно напоминание о сжатии за сессию, чтобы не спамить модель.
        this._compactNudged = false;

        this.providerId = localStorage.getItem(LAST_PROVIDER_KEY) || 'gigachat';
        this.modelId = localStorage.getItem(LAST_MODEL_KEY) || '';
        const savedRole = localStorage.getItem(ROLE_KEY);
        this.roleId = ROLES[savedRole] ? savedRole : DEFAULT_ROLE;

        // Сохранённая роль должна сразу открыть свои группы инструментов
        // (например, Учителю — группу lesson), не дожидаясь переключения роли.
        if (this.editor.mcpManager) {
            this.editor.mcpManager.setRoleGroups(getRole(this.roleId).groups || ['core']);
        }

        this.panel = new AiChatPanel({
            container: host.container,
            onSend: () => this._trySend(),
            onNewChat: () => this.newChat(),
            onModelMenu: () => this._openModelMenu(),
            onSettings: () => this.settingsModal.open(this.providerId),
            onAttachFiles: (files) => this._addAttachments(files),
            onRemoveAttachment: (id) => this._removeAttachment(id),
            onImageClick: host.onImageClick,
            onHistoryOpen: (id, namespace) => this.openConversation(id, namespace),
            onHistoryDelete: (id, namespace) => this.deleteConversation(id, namespace),
            onHistoryGroupToggle: () => this.setHistoryGrouping(!this.historyGroupByNamespace),
            onHistorySettings: () => this.settingsModal.open(this.providerId),
            onHistoryClear: () => this.clearHistory()
        });

        if (!this.panel.available) {
            console.warn('[AI] Разметка чата не найдена в DOM — ассистент выключен.');
            return;
        }

        this.settingsModal = new AiSettingsModal({
            client: this.client,
            onChanged: () => this._onSettingsChanged(),
            onModelPick: (providerId, model) => this._selectModel(providerId, model),
            confirm: host.confirm
        });

        if (host.settingsButton) {
            host.settingsButton.addEventListener('click', () => this.settingsModal.open(this.providerId));
        }

        this.panel.init();
        this.panel.setHistoryEnabled(this.historyEnabled, this.historyLayout);
        this.panel.setHistoryGrouping(this.historyGroupByNamespace);
        this.panel.setUsageVisible(loadAiSettings().showUsageBar !== false);
        this.panel.renderRoleMenu(Object.values(ROLES), (roleId) => this.setRole(roleId));
        this.panel.setRole(getRole(this.roleId));
        this._init().catch((err) => {
            console.error('[AI] Инициализация не удалась:', err);
            this.panel.addMessage('error', `Не удалось запустить ассистента: ${err.message}`);
        });
    }

    // ======================================================================
    //  Инициализация
    // ======================================================================
    async _init() {
        await this.client.load();

        if (!this.client.providers.length) {
            this.panel.addMessage('error', 'Каталог провайдеров пуст (providers.json).');
            return;
        }

        // Готовность API КонтрCAD спрашиваем у сервера: «скоро» снимается
        // автоматически, когда на сервере включён ИИ и настроена модель.
        await this.client.refreshPublicStatus();
        await this.client.refreshKeys();
        await this._refreshModels();
        this._syncModel();
        this._showWelcome();
        await this._initHistory({ autoOpen: true });

        console.log(
            `[AI] Ассистент готов: ${this.providerId || '—'}/${this.modelId || '—'}, ` +
            `транспорт: ${this.client.isDesktop ? 'встроенный прокси' : 'браузер'}, ` +
            `провайдеров: ${this.client.providers.length}, подключено: ${this._connectedProviders().length}`
        );
    }

    async _initHistory({ autoOpen = false } = {}) {
        if (!this.historyEnabled) return;
        try {
            if (!this.historyStore) this.historyStore = new IndexedDBStore();
            const items = this.historyGroupByNamespace
                ? await this.historyStore.listAll()
                : await this.historyStore.list(this.historyNamespace);
            this.panel.renderHistoryList(items, this.historyId, {
                groupByNamespace: this.historyGroupByNamespace,
                currentNamespace: this.historyNamespace,
                currentProjectName: this.historyProjectName
            });
            if (autoOpen && !this.historyId) {
                const latest = this.historyGroupByNamespace
                    ? items.find((item) => item.namespace === this.historyNamespace)
                    : items[0];
                if (latest) await this.openConversation(latest.id);
            }
        } catch (err) {
            console.warn('[AI] История недоступна:', err);
            this.historyEnabled = false;
            this.panel.setHistoryEnabled(false, this.historyLayout);
        }
    }

    /** Провайдеры, к которым уже есть доступ: свой ключ, локальная модель или аккаунт. */
    _connectedProviders() {
        return this.client.providers.filter((provider) => {
            if (provider.comingSoon) return false;
            if (!this.client.isDesktop && provider.transport === 'proxy') return false;
            if (provider.auth === 'bearer-jwt') return this._loggedIn();
            return provider.auth === 'none' || this.client.hasKey(provider.id);
        });
    }

    /** Есть ли сессия API КонтрCAD: access-токен или refresh для его получения. */
    _loggedIn() {
        const auth = this.editor.accountManager && this.editor.accountManager.auth;
        return !!(auth && (auth.token || auth.refreshToken));
    }

    /** Плоский список «провайдер + модель» для меню композера (по алфавиту). */
    _modelEntries() {
        const entries = [];

        for (const provider of this._connectedProviders()) {
            const models = this.client.modelsFor(provider.id)
                .map((model) => ({ model, label: this.client.labelFor(provider.id, model) }))
                .sort((a, b) => a.label.localeCompare(b.label, 'ru', { numeric: true, sensitivity: 'base' }));

            for (const item of models) {
                entries.push({
                    providerId: provider.id,
                    providerLabel: provider.label,
                    model: item.model,
                    label: item.label
                });
            }
        }
        return entries;
    }

    /** Подтягивает списки моделей у подключённых провайдеров (кэш на 6 часов). */
    async _refreshModels() {
        const providerIds = this._connectedProviders()
            .filter((provider) => this.client.modelsUrlFor(provider))
            // В браузере не опрашиваем localhost/LAN на старте: Chrome показывает
            // запрос «Доступ к другим приложениям» (Local Network Access).
            // Локальный провайдер обновится, когда его явно выберут.
            .filter((provider) => this.client.isDesktop
                || !this.client.isLocalProvider(provider)
                || provider.id === this.providerId)
            .map((provider) => provider.id);

        if (!providerIds.length) return [];
        return await this.client.refreshModelsIfStale(providerIds);
    }

    _syncModel() {
        const connected = this._connectedProviders();
        // Сначала провайдеры со своим ключом, затем API КонтрCAD (по подписке),
        // и только потом локальные/бесплатные вроде Ollama.
        const keyed = connected.filter((provider) => provider.auth !== 'none' && provider.auth !== 'bearer-jwt');

        if (!connected.some((provider) => provider.id === this.providerId)) {
            const preferred = keyed[0]
                || connected.find((provider) => provider.auth === 'bearer-jwt')
                || connected.find((provider) => provider.auth !== 'none')
                || connected[0];
            this.providerId = preferred ? preferred.id : '';
        }

        if (!this.providerId) {
            this.modelId = '';
            this.panel.setModelLabel('', false);
            return;
        }

        const models = this.client.modelsFor(this.providerId);
        if (!models.includes(this.modelId)) {
            this.modelId = this.client.pickModel(this.providerId);
        }
        if (this.modelId) localStorage.setItem(LAST_MODEL_KEY, this.modelId);
        this.panel.setModelLabel(
            this.modelId ? this.client.labelFor(this.providerId, this.modelId) : '',
            !!this.modelId
        );
    }

    _openModelMenu() {
        this.panel.openModelMenu({
            entries: this._modelEntries(),
            current: { providerId: this.providerId, model: this.modelId },
            onSelect: (providerId, model) => this._selectModel(providerId, model),
            onSettings: () => this.settingsModal.open(this.providerId)
        });
    }

    _transportLabel() {
        const provider = this.client.get(this.providerId);
        if (!provider) return '';
        if (this.client.isDesktop) return 'встроенный прокси';
        return provider.transport === 'proxy' ? 'только десктоп' : 'напрямую из браузера';
    }

    _showWelcome() {
        const provider = this.client.get(this.providerId);
        if (!provider || !this.modelId) {
            this.panel.showWelcome({
                providerLabel: '',
                model: '',
                note: this._connectedProviders().length
                    ? 'Список моделей пуст — обновите его в настройках ИИ.'
                    : 'Выберите провайдера и введите ключ в настройках ИИ.'
            });
            return;
        }

        this.panel.showWelcome({
            providerLabel: provider.label,
            model: this.client.labelFor(this.providerId, this.modelId),
            note: `Транспорт: ${this._transportLabel()}`
        });
    }

    _refreshWelcomeIfEmpty() {
        if (this.panel.history && this.panel.history.querySelector('.ai-chat-welcome')) {
            this._showWelcome();
        }
    }

    // ======================================================================
    //  Настройки и выбор модели
    // ======================================================================
    async _onSettingsChanged() {
        this.panel.setUsageVisible(loadAiSettings().showUsageBar !== false);
        try { await this._refreshModels(); } catch (_) { /* нет сети — не страшно */ }
        this._syncModel();
        this._refreshWelcomeIfEmpty();
    }

    _selectModel(providerId, model) {
        if (providerId) {
            this.providerId = providerId;
            localStorage.setItem(LAST_PROVIDER_KEY, providerId);
        }
        this.modelId = model || '';
        if (this.modelId) localStorage.setItem(LAST_MODEL_KEY, this.modelId);
        // Другая модель — другое зрение: определяем заново.
        this._visionCapable = undefined;

        this.panel.setModelLabel(
            this.modelId ? this.client.labelFor(this.providerId, this.modelId) : '',
            !!this.modelId
        );
        this._refreshWelcomeIfEmpty();
    }

    // ======================================================================
    //  Роли
    // ======================================================================
    /**
     * Смена роли: меняет системный промпт и набор инструментов.
     * История диалога сохраняется — можно спросить «что ты сейчас сделал».
     */
    setRole(roleId) {
        const id = ROLES[roleId] ? roleId : DEFAULT_ROLE;
        const role = getRole(id);
        const changed = id !== this.roleId;

        this.roleId = id;
        localStorage.setItem(ROLE_KEY, id);
        this.panel.setRole(role);

        // У ролей с полными правами — свой набор групп; у read-only работает
        // белый список инструментов, группы не трогаем.
        if (this.editor.mcpManager && !role.readOnly) {
            this.editor.mcpManager.setRoleGroups(role.groups || ['core']);
        }

        if (changed) this.panel.addMessage('assistant', `Режим: ${role.label} — ${role.hint}.`);
        return role;
    }

    // ======================================================================
    //  Вложения
    // ======================================================================
    async _addAttachments(files) {
        for (const file of files) {
            if (this.attachments.length >= MAX_ATTACHMENTS) {
                this.panel.addMessage('error', `Можно приложить не больше ${MAX_ATTACHMENTS} файлов на сообщение.`);
                break;
            }

            if (file.type && file.type.startsWith('image/')) {
                // Картинки отправляем как есть: поддерживает ли модель vision,
                // знает только её API (при ошибке сервер вернёт понятный ответ).
                if (file.size > MAX_IMAGE_BYTES) {
                    this.panel.addMessage('error', `Изображение «${file.name}» больше 6 МБ.`);
                    continue;
                }
                try {
                    const image = await this._readImage(file);
                    this.attachments.push({
                        id: `a${++this._attachmentSeq}`,
                        kind: 'image',
                        name: file.name || 'изображение',
                        dataUrl: image.dataUrl,
                        preview: image.preview
                    });
                } catch (err) {
                    this.panel.addMessage('error', `Не удалось прочитать «${file.name}»: ${err.message}`);
                }
                continue;
            }

            const extension = (file.name.split('.').pop() || '').toLowerCase();
            if (TEXT_EXTENSIONS.has(extension) || (file.type && file.type.startsWith('text/'))) {
                if (file.size > 2 * 1024 * 1024) {
                    this.panel.addMessage('error', `Файл «${file.name}» больше 2 МБ.`);
                    continue;
                }
                const text = await file.text();
                this.attachments.push({
                    id: `a${++this._attachmentSeq}`,
                    kind: 'text',
                    name: file.name,
                    text: text.slice(0, MAX_TEXT_CHARS)
                });
                continue;
            }

            this.panel.addMessage('error',
                `Файл «${file.name}» не поддерживается. Можно изображения и текстовые файлы ` +
                '(txt, md, csv, json, код, dxf).');
        }

        this.panel.setAttachments(this.attachments);
    }

    _removeAttachment(id) {
        this.attachments = this.attachments.filter((item) => item.id !== id);
        this.panel.setAttachments(this.attachments);
    }

    _readImage(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error('ошибка чтения'));
            reader.onload = () => {
                const dataUrl = String(reader.result || '');
                const image = new Image();
                image.onerror = () => reject(new Error('битое изображение'));
                image.onload = () => {
                    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(image.width, image.height));
                    if (scale === 1 && dataUrl.length < 1_500_000) {
                        resolve({ dataUrl, preview: dataUrl });
                        return;
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.max(1, Math.round(image.width * scale));
                    canvas.height = Math.max(1, Math.round(image.height * scale));
                    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
                    const resized = canvas.toDataURL('image/jpeg', 0.85);
                    resolve({ dataUrl: resized, preview: resized });
                };
                image.src = dataUrl;
            };
            reader.readAsDataURL(file);
        });
    }

    _buildUserMessage(text) {
        const textFiles = this.attachments.filter((item) => item.kind === 'text');
        const images = this.attachments.filter((item) => item.kind === 'image');

        let full = text;
        for (const file of textFiles) {
            full += `\n\n[Файл: ${file.name}]\n\`\`\`\n${file.text}\n\`\`\``;
        }

        if (!images.length) return { role: 'user', content: full };

        // Модель принимает картинки — значит умеет vision, и результаты рендера
        // тоже имеет смысл ей показывать.
        this._visionEnabled = true;

        return {
            role: 'user',
            content: [
                { type: 'text', text: full || 'Посмотри на изображение и опиши, что на нём.' },
                ...images.map((image) => ({ type: 'image_url', image_url: { url: image.dataUrl } }))
            ]
        };
    }

    _attachmentLabel() {
        if (!this.attachments.length) return '';
        const names = this.attachments.map((item) => item.name).join(', ');
        return `\n📎 ${names}`;
    }

    // ======================================================================
    //  Отправка и цикл инструментов
    // ======================================================================
    _trySend() {
        if (this._sending) {
            this.stop();
            return;
        }
        const text = this.panel.getInputValue().trim();
        if (!text && !this.attachments.length) return;
        this.panel.clearInput();
        this.sendMessage(text);
    }

    async sendMessage(text) {
        if (!this.panel.available || this._sending) return;

        // Ключ могли сохранить в другом окне/сессии — обновляем статус перед проверкой.
        if (!this.providerId) {
            await this.client.refreshKeys();
            this._syncModel();
        }

        // Список моделей мог ещё не приехать (первый запуск с новым ключом).
        if (this.providerId && !this.modelId) {
            try { await this._refreshModels(); } catch (_) { /* offline */ }
            this._syncModel();
        }

        const provider = this.client.get(this.providerId);
        if (!provider || !this.modelId) {
            this.panel.addMessage('error', 'Модель не выбрана — откройте настройки ИИ.');
            this.settingsModal.open(this.providerId);
            return;
        }

        if (provider.auth === 'bearer-jwt' && !this._loggedIn()) {
            this.panel.addMessage('error', `Для ${provider.label} войдите в аккаунт КонтрCAD.`);
            this.settingsModal.open(this.providerId);
            return;
        }

        if (provider.auth !== 'none' && provider.auth !== 'bearer-jwt' && !this.client.hasKey(this.providerId)) {
            await this.client.refreshKeys();
            if (!this.client.hasKey(this.providerId)) {
                this.panel.addMessage('error', `Для ${provider.label} не задан ключ — откройте настройки ИИ.`);
                this.settingsModal.open(this.providerId);
                return;
            }
        }

        if (!text && !this.attachments.length) return;

        // Страховка до отправки: слишком тяжёлые вложения провайдер всё равно отклонит
        const attachmentBytes = this.attachments.reduce((sum, item) => {
            return sum + (item.dataUrl ? item.dataUrl.length : (item.text || '').length);
        }, 0);
        if (attachmentBytes > 12 * 1024 * 1024) {
            this.panel.addMessage('error', 'Вложения слишком большие — уберите часть и отправьте снова.');
            return;
        }

        this._sending = true;
        this._stopRequested = false;
        this.panel.setBusy(true);

        try {
            await this._runTurn(text || '');
        } catch (err) {
            if (err && /Остановлено/.test(err.message || '')) return;
            console.error('[AI]', err);
            this.panel.addMessage('error', err && err.message ? err.message : String(err));
        } finally {
            this._sending = false;
            this._stopRequested = false;
            this._cancelThinking();
            this.panel.setBusy(false);
            this.panel.focusInput();
            this.saveHistory().catch(() => {});
            const waiters = this._idleWaiters.splice(0);
            for (const resolve of waiters) resolve();
        }
    }

    _waitForIdle() {
        if (!this._sending) return Promise.resolve();
        return new Promise((resolve) => this._idleWaiters.push(resolve));
    }

    _params() {
        const ai = loadAiSettings();
        this.editor.mcpManager?.setGroupMode(ai.groupMode);
        const params = {};
        if (ai.temperature !== undefined && ai.temperature !== null && ai.temperature !== '') {
            params.temperature = Number(ai.temperature);
        }
        if (ai.maxTokens) params.max_tokens = Number(ai.maxTokens);

        // Глубина размышлений. GigaChat AI Studio принимает reasoning_effort и
        // при этом продолжает вызывать инструменты (проверено на GigaChat-4 и
        // 3.5-Ultra-Reasoning). Остальным провайдерам параметр не шлём, чтобы
        // не получить 400 на незнакомое поле.
        const provider = this.providerId ? this.client.get(this.providerId) : null;
        const effort = ai.reasoningEffort;
        if (provider && provider.id === 'gigachat' && effort && effort !== 'off') {
            params.reasoning_effort = effort;
        }
        return params;
    }

    /** Показываем «думает» с небольшой задержкой, чтобы не мигать на быстрых ответах. */
    _scheduleThinking() {
        this._cancelThinking();
        this._thinkingTimer = setTimeout(() => {
            this._thinkingTimer = null;
            this.panel.showThinking();
        }, 250);
    }

    _cancelThinking() {
        if (this._thinkingTimer) {
            clearTimeout(this._thinkingTimer);
            this._thinkingTimer = null;
        }
        this.panel.hideThinking();
    }

    /**
     * Держит частоту запросов в пределах настройки.
     *
     * Агент делает по запросу на шаг, а провайдеры ограничивают частоту
     * (GigaChat AI Studio — 25/мин). При превышении шлюз отвечает не 429,
     * а 502/504 — поэтому выдерживаем паузу сами.
     */
    async _waitForModelSlot() {
        const rpm = Number(loadAiSettings().requestsPerMinute);
        if (!isFinite(rpm) || rpm <= 0) return;
        const minInterval = 60_000 / rpm;
        const since = Date.now() - (this._lastModelCallAt || 0);
        if (since < minInterval) {
            await new Promise((resolve) => setTimeout(resolve, minInterval - since));
        }
        this._lastModelCallAt = Date.now();
    }

    /**
     * Чинит парность «assistant.tool_calls → tool-результаты».
     *
     * Провайдеры со строгой валидацией (DeepSeek) отвечают 400, если хотя бы
     * один tool_call остался без ответа или ответ «висит» без вызова. Такое
     * бывает после остановки посреди выполнения, после обрезки истории и при
     * смене провайдера с другой схемой. Перед каждым запросом приводим историю
     * в валидный вид: недостающие ответы добавляем заглушкой, осиротевшие
     * tool-сообщения выбрасываем.
     */
    _repairToolPairing() {
        const list = Array.isArray(this.messages) ? this.messages : [];
        const fixed = [];

        for (let i = 0; i < list.length; i += 1) {
            const message = list[i];
            if (!message || typeof message !== 'object') continue;
            if (message.role === 'tool') continue; // осиротевший ответ — выбросить

            fixed.push(message);

            const calls = message.role === 'assistant' && Array.isArray(message.tool_calls)
                ? message.tool_calls
                : null;
            if (!calls || calls.length === 0) continue;

            const ids = new Set(calls.map((call) => call.id));
            const answered = new Set();
            let j = i + 1;
            while (j < list.length && list[j] && list[j].role === 'tool') {
                const toolMessage = list[j];
                if (ids.has(toolMessage.tool_call_id) && !answered.has(toolMessage.tool_call_id)) {
                    answered.add(toolMessage.tool_call_id);
                    fixed.push(toolMessage);
                }
                j += 1;
            }

            for (const call of calls) {
                if (answered.has(call.id)) continue;
                fixed.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    name: call.function ? call.function.name : 'tool',
                    content: JSON.stringify({ text: 'вызов прерван' })
                });
            }
            i = j - 1;
        }

        this.messages = fixed;
    }

    async _callModel() {
        await this._waitForModelSlot();
        this._repairToolPairing();
        const ai = loadAiSettings();
        const args = {
            providerId: this.providerId,
            model: this.modelId,
            messages: this.messages,
            system: systemPromptFor(this.roleId),
            tools: this._openAITools(),
            params: this._params()
        };

        this._scheduleThinking();

        // Картинки отправляем всем провайдерам: понимает их API или нет —
        // знает только он. Если ответит «такое не принимаю», повторяем запрос
        // без изображений, чтобы ход не падал.
        const callWithVisionFallback = async (fn) => {
            try {
                return await fn(args.messages);
            } catch (err) {
                const message = err && err.message;
                if (!this._hasImageMessages(args.messages) || !this._looksLikeImageError(message)) throw err;
                console.warn('[AI] Провайдер не принимает изображения — повторяю без них:', message);
                this._visionCapable = false;
                this.messages = this._stripImageMessages(this.messages);
                args.messages = this.messages;
                return await fn(args.messages);
            }
        };

        try {
            if (!ai.stream) {
                const callStarted = Date.now();
                const plain = await callWithVisionFallback((messages) => this.client.chat({ ...args, messages }));
                this._recordUsage(plain.usage, Date.now() - callStarted, this.providerId);
                const names = (plain.toolCalls || []).map((call) => call.name);
                if (names.length) {
                    this.panel.removeWelcome();
                    const step = this.panel.startStreamMessage();
                    step.finish(plain.content || '', { tools: names.map(name => this._toolInfo(name)) });
                } else if (plain.content) {
                    this.panel.addMessage('assistant', this._humanizeAliases(plain.content));
                }
                return plain;
            }

            let bubble = null;
            const callStarted = Date.now();
            const result = await callWithVisionFallback((messages) => this.client.chatStream({
                ...args,
                messages,
                onDelta: (delta) => {
                    if (!delta || !delta.text) return;
                    if (delta.type !== 'text' && delta.type !== 'reasoning') return;
                    if (this._stopRequested) return;
                    this._cancelThinking();
                    if (!bubble) {
                        this.panel.removeWelcome();
                        bubble = this.panel.startStreamMessage();
                    }
                    if (delta.type === 'reasoning') bubble.pushReasoning(delta.text);
                    else bubble.push(delta.text);
                }
            }));
            this._recordUsage(result.usage, Date.now() - callStarted, this.providerId);

            // GigaChat при вызове функции не присылает ни текста, ни размышлений —
            // только function_call. Без этого блока шаг вообще не появлялся в чате,
            // и было не видно, какую операцию выполняет модель. Та же страховка
            // нужна, если провайдер вернул текст без стриминговых дельт.
            if (!bubble && (result.content || (result.toolCalls || []).length)) {
                this.panel.removeWelcome();
                bubble = this.panel.startStreamMessage();
            }

            if (bubble) {
                bubble.finish(this._humanizeAliases(result.content), {
                    tools: (result.toolCalls || []).map(call => this._toolInfo(call.name))
                });
            }
            return result;
        } finally {
            this._cancelThinking();
        }
    }

    /** Учесть usage одного ответа модели и обновить строку под чатом. */
    _recordUsage(usage, elapsedMs, providerId = this.providerId) {
        this.usage.steps += 1;

        const stats = normalizeUsage(usage, providerId);
        if (stats) {
            this.usage.known = true;
            this.usage.promptTokens += stats.prompt;
            this.usage.completionTokens += stats.completion;
            this.usage.totalTokens += stats.total;
            this.usage.cachedTokens += stats.cached;
            if (stats.hasCache) this.usage.cacheKnown = true;
            this.usage.last = {
                known: true,
                ...stats,
                elapsedMs: Math.max(0, Number(elapsedMs) || 0)
            };
        } else {
            this.usage.last = {
                known: false,
                elapsedMs: Math.max(0, Number(elapsedMs) || 0)
            };
        }

        this._renderUsage();
    }

    _renderUsage() {
        if (!this.panel?.updateUsage) return;
        const modelLabel = this.modelId
            ? this.client.labelFor(this.providerId, this.modelId)
            : '';
        this.panel.updateUsage(this.usage, {
            modelLabel,
            messages: this.messages.length
        });
    }

    /** Индекс текущего assistant.tool_calls — его нельзя потерять при сжатии. */
    _currentAssistantIndex() {
        for (let i = this.messages.length - 1; i >= 0; i -= 1) {
            const message = this.messages[i];
            if (message?.role === 'assistant'
                && Array.isArray(message.tool_calls) && message.tool_calls.length) {
                return i;
            }
        }
        return Math.max(0, this.messages.length - 1);
    }

    /** Окно контекста, если провайдер прислал его в метаданных модели. */
    _contextWindowTokens() {
        return this.client?.contextWindowFor?.(this.providerId, this.modelId) || undefined;
    }

    /** Один раз напоминаем модели, что пора сжать историю. */
    _maybeNudgeCompact() {
        if (this._compactNudged) return;
        const last = this.usage.last;
        if (!shouldNudgeCompact(
            last?.known ? last.prompt : 0,
            this.messages.length,
            this._contextWindowTokens()
        )) return;

        this._compactNudged = true;
        this.messages.push({
            role: 'user',
            content:
                `${COMPACT_NUDGE_PREFIX} Контекст диалога разросся. Вызови ` +
                'compact_context({summary}) и сохрани в summary решения, обещания, ' +
                'что сделано и что осталось. UUID, координаты и id операций не перечисляй.'
        });
    }

    /** compact_context({summary}): заменить старую историю сводкой. */
    _compactContext(args = {}) {
        const summary = String(args?.summary || '').trim();
        if (!summary) {
            return {
                content: [{ type: 'text', text: 'Ошибка: summary пустой.' }],
                isError: true
            };
        }

        const result = compactMessages(this.messages, summary, {
            mustKeepFrom: this._currentAssistantIndex()
        });
        if (!result) {
            return {
                content: [{
                    type: 'text',
                    text: 'Сжимать нечего: история короткая. Продолжай работу; факты о сцене — из get_scene_state.'
                }]
            };
        }

        this.messages = result.messages;
        this._compactNudged = true;
        return {
            content: [{
                type: 'text',
                text: `Контекст сжат: ${result.removed} сообщений заменены сводкой, ` +
                    `оставлено ${result.kept}. Продолжай с текущего шага; факты о сцене — из get_scene_state.`
            }]
        };
    }

    /** Похоже ли сообщение провайдера на переполнение контекста. */
    _isContextOverflowError(err) {
        const text = String(err?.message || err || '');
        return /exceeds.{0,60}context|context.{0,60}(length|window|size)|maximum.{0,60}context|too many tokens|too long|превыш.{0,60}контекст|контекст.{0,60}превыш/i.test(text);
    }

    /**
     * Аварийное сжатие после ошибки переполнения. Обычный compact_context
     * здесь не годится: модели может не хватить места даже на сводку.
     */
    _compactForOverflow(keepRecent = 4) {
        const result = compactMessages(
            this.messages,
            'Аварийное сжатие: контекст переполнен, старые детали диалога удалены. ' +
            'Решения и текущую задачу сохрани в дальнейшей работе; факты о сцене — из get_scene_state.',
            { keepRecent }
        );
        if (!result) return false;

        this.messages = result.messages;
        this._compactNudged = true;
        this.panel.addMessage('assistant',
            `🗜 Контекст переполнен — история аварийно сжата (${result.removed} сообщений).`);
        return true;
    }

    async _runTurn(userText) {
        this.panel.removeWelcome();
        this.usage.turns += 1;
        this._renderUsage();
        const outgoingImages = this.attachments.filter((item) => item.kind === 'image');
        this.panel.addMessage(
            'user',
            (userText || '(вложение)') + this._attachmentLabel(),
            { images: outgoingImages }
        );

        const userMessage = this._buildUserMessage(userText);
        this.messages.push(userMessage);

        this.attachments = [];
        this.panel.setAttachments([]);

        const myRunId = ++this._runId;
        const started = Date.now();
        let lastSignature = '';
        let repeats = 0;
        let compactedThisTurn = false;
        let contextRetries = 0;

        // Лимит времени на ход — из настроек: локальным моделям 10 минут мало,
        // а 0 отключает ограничение совсем.
        const turnTimeoutMin = Number(loadAiSettings().turnTimeoutMin);
        const maxTurnMs = (!isFinite(turnTimeoutMin) || turnTimeoutMin <= 0)
            ? Infinity
            : turnTimeoutMin * 60_000;

        for (let step = 0; step < MAX_ITER; step += 1) {
            if (this._stopRequested || myRunId !== this._runId) return;
            if (Date.now() - started > maxTurnMs) {
                this.panel.addMessage('error',
                    `⏱ Ход занял больше ${Math.round(maxTurnMs / 60000)} минут — остановил, чтобы не зависнуть. ` +
                    'Увеличьте таймаут хода в настройках ИИ или разбейте задачу на части.');
                return;
            }

            this._maybeNudgeCompact();

            let response;
            try {
                response = await this._callModel();
            } catch (err) {
                // Провайдер может не сообщать размер окна, и мы промахнёмся.
                // Тогда сжимаем историю аварийно и повторяем запрос.
                if (contextRetries < 2 && this._isContextOverflowError(err)
                    && this._compactForOverflow(contextRetries === 0 ? 4 : 2)) {
                    contextRetries += 1;
                    continue;
                }
                throw err;
            }
            const { content, toolCalls, reasoning, finishReason } = response;

            if (this._stopRequested || myRunId !== this._runId) return;

            // GigaChat помечает тематический отказ как finish_reason: blacklist.
            // Без этого в чат попадал обрубок ответа вида «Брелок готов:…не входит
            // в допустимые функции», хотя геометрия уже построена.
            if (finishReason === 'blacklist') {
                this.panel.addMessage('error',
                    '⛔ Провайдер отклонил запрос по тематическим ограничениям (finish_reason: blacklist). ' +
                    'Переформулируйте задачу или выберите другого провайдера.');
                return;
            }

            // Модель ответила текстом — ход закончен.
            if (!toolCalls.length) {
                this.messages.push({ role: 'assistant', content });
                // GigaChat иногда возвращает только reasoning_content: ни текста,
                // ни вызова инструмента, finish_reason пустой. Раньше в этом случае
                // в чат не попадало ничего, и выглядело, будто ассистент промолчал.
                if (!content) {
                    this.panel.addMessage('assistant', reasoning
                        ? '(ответ пуст: модель вернула только рассуждения — повторите запрос или смените модель)'
                        : '(пустой ответ)');
                }
                return;
            }

            // Защита от зацикливания: повторяем ровно тот же вызов подряд.
            // Одинаковые инструменты с разными аргументами — это нормальная сборка.
            const signature = toolCalls
                .map((call) => `${call.name}:${JSON.stringify(call.args)}`)
                .join('|');
            if (signature === lastSignature) repeats += 1;
            else {
                lastSignature = signature;
                repeats = 1;
            }

            if (repeats >= MAX_IDENTICAL_CALLS) {
                this.panel.addMessage('error',
                    `⛔ Похоже, я повторяю один и тот же вызов «${toolCalls[0].name}» ${repeats} раз подряд. ` +
                    'Остановился, чтобы не тратить токены. Попробуйте переформулировать запрос.');
                return;
            }

            this.messages.push({
                role: 'assistant',
                content: content || '',
                tool_calls: toolCalls.map((call) => ({
                    id: call.id,
                    type: 'function',
                    function: { name: call.name, arguments: JSON.stringify(call.args) }
                }))
            });

            // Пока инструменты работают, тоже показываем «думает»
            this._scheduleThinking();

            // У legacy-протокола GigaChat нет call-id: при повторных вызовах одной
            // функции модель теряет связь «вызов → результат» и просит то же самое
            // снова. Повторно такие вызовы не выполняем — иначе сцена заполняется
            // дублями, — а возвращаем модели прошлый результат с пометкой.
            const doneCalls = new Map();
            const answered = new Set();

            for (const call of toolCalls) {
                if (this._stopRequested || myRunId !== this._runId) {
                    // Прерываемся на середине: закрываем оставшиеся вызовы
                    // заглушками, иначе история останется с «висячим»
                    // tool_calls, и следующий запрос провайдер отвергнет
                    // (DeepSeek: «insufficient tool messages following tool_calls»).
                    for (const pending of toolCalls) {
                        if (answered.has(pending.id)) continue;
                        this.messages.push({
                            role: 'tool',
                            tool_call_id: pending.id,
                            name: pending.name,
                            content: JSON.stringify({ text: 'вызов прерван' })
                        });
                        answered.add(pending.id);
                    }
                    return;
                }

                const tool = this.editor.mcpManager
                    && this.editor.mcpManager.tools.find((item) => item.name === call.name);
                const role = getRole(this.roleId);

                const signature = `${call.name}:${JSON.stringify(call.args)}`;
                let result;
                if (call.name === COMPACT_TOOL_NAME) {
                    // Внутренний инструмент чата: в mcp.tools его нет.
                    if (compactedThisTurn) {
                        result = {
                            content: [{
                                type: 'text',
                                text: '⚠️ Контекст уже сжат в этом ходе. Продолжай работу.'
                            }]
                        };
                    } else {
                        compactedThisTurn = true;
                        result = this._compactContext(call.args || {});
                    }
                } else if (doneCalls.has(signature)) {
                    result = {
                        content: [{
                            type: 'text',
                            text: `⚠️ Повторно не выполнял: этот вызов уже выполнен в этом ходе. `
                                + `Его результат: ${doneCalls.get(signature)}`
                        }]
                    };
                } else if (role.confirmActions && !this._isReadOnlyTool(call.name)
                    && !(await this.panel.confirmAction({
                        roleLabel: this._translate(role.label),
                        actionText: this._translate('хочет выполнить действие.'),
                        toolName: call.name,
                        toolTitle: this._toolInfo(call.name).title,
                        args: call.args
                    }))) {
                    // Система прав: изменяющий вызов в ролях Учитель/Аналитик
                    // выполняется только после подтверждения пользователя.
                    result = {
                        content: [{
                            type: 'text',
                            text: `Пользователь отклонил выполнение «${call.name}». Не выполняй его; ` +
                                'объясни, что можно сделать, и предложи альтернативу.'
                        }],
                        isError: true
                    };
                } else if (tool) {
                    try {
                        // Модель работает с короткими псевдонимами (o1, o2) —
                        // перед вызовом разворачиваем их в настоящие UUID.
                        result = await tool.execute(this._expandAliases(call.args));
                    } catch (err) {
                        result = {
                            content: [{ type: 'text', text: `Ошибка: ${err.message}` }],
                            isError: true
                        };
                    }
                } else {
                    result = {
                        content: [{ type: 'text', text: `Инструмент «${call.name}» не найден` }],
                        isError: true
                    };
                }

                if (!doneCalls.has(signature)) {
                    doneCalls.set(signature, this._extractToolResultText(result));
                }

                this.messages.push({
                    role: 'tool',
                    tool_call_id: call.id,
                    name: call.name,
                    // Наружу отдаём короткие псевдонимы вместо 36-символьных UUID:
                    // модели проще их копировать, и они дешевле по токенам.
                    content: JSON.stringify({ text: this._shortenUuids(this._extractToolResultText(result)) })
                });
                answered.add(call.id);

                // Рендеры возвращаются картинкой. Показываем её в чате, чтобы
                // пользователь видел результат, и — если модель умеет vision —
                // передаём ей: иначе «сравни с картинкой» невыполнимо.
                const imageParts = (result.content || [])
                    .filter((part) => part.type === 'image' && part.data);
                if (imageParts.length) {
                    const dataUrls = imageParts.map((part) => ({
                        dataUrl: `data:${part.mimeType || 'image/png'};base64,${part.data}`,
                        name: call.name,
                        title: `Рендер: ${call.name}`
                    }));
                    this.panel.addMessage('assistant', `Рендер: ${call.name}`, { images: dataUrls });

                    // Картинку отдаём модели всегда: понимает ли её API — решает
                    // сам провайдер. Если он откажется, _callModel повторит
                    // запрос без изображений (см. _stripImageMessages).
                    this.messages.push({
                        role: 'user',
                        content: [
                            { type: 'text', text: `Изображение от инструмента ${call.name}:` },
                            ...dataUrls.map((image) => ({
                                type: 'image_url',
                                image_url: { url: image.dataUrl }
                            }))
                        ]
                    });
                }
            }

            this._cancelThinking();
        }

        this._cancelThinking();
        this.panel.addMessage(
            'assistant',
            `Остановился после ${MAX_ITER} шагов — напишите «продолжи», чтобы доделать.`
        );
    }

    stop() {
        if (!this._sending) return;
        this._stopRequested = true;
        this._cancelThinking();
        try { this.client.abort(); } catch (_) { /* ignore */ }
        this.panel.addMessage('error', '⏹ Остановлено пользователем');
    }

    _clearChat() {
        this.messages = [];
        this.attachments = [];
        this._runId++;
        this.usage = emptyUsageStats();
        this._compactNudged = false;
        this._uuidToAlias = new Map(); // новый чат — новые псевдонимы объектов
        this._aliasToUuid = new Map();
        this._aliasSeq = 0;
        // Группы возвращаем к набору текущей роли: открытые в прошлом чате
        // группы тащат лишние схемы, но роль (например, Учитель) сохраняет свои.
        if (this.editor.mcpManager) {
            const role = getRole(this.roleId);
            this.editor.mcpManager.setRoleGroups(role.groups || ['core']);
        }
        this.panel.clearHistory();
        this.panel.resetUsage();
        this.panel.setAttachments([]);
        this._showWelcome();
    }

    // ======================================================================
    //  История диалогов
    // ======================================================================
    async saveHistory({ touch = true } = {}) {
        if (!this.historyEnabled || !this.historyStore) return;
        const transcript = this.panel?.getTranscript ? this.panel.getTranscript() : [];
        if (!this.messages.length && !transcript.length) return;
        if (this._savingHistory) await this._savingHistory;

        const updatedAt = touch
            ? Date.now()
            : (this.historyUpdatedAt || this.historyCreatedAt || Date.now());
        const conversation = {
            id: this.historyId || createHistoryId(),
            namespace: this.historyNamespace,
            projectName: this.historyProjectName || null,
            projectUid: this.historyProjectUid || null,
            title: titleFromTranscript(transcript),
            createdAt: this.historyCreatedAt || Date.now(),
            updatedAt,
            version: HISTORY_VERSION,
            messages: cloneMessagesForHistory(this.messages),
            display: transcript
        };

        this._savingHistory = (async () => {
            try {
                const saved = await this.historyStore.save(conversation);
                this.historyId = saved.id || conversation.id;
                this.historyCreatedAt = saved.createdAt || conversation.createdAt;
                this.historyUpdatedAt = saved.updatedAt || updatedAt;
                await this._refreshHistoryList();
            } catch (err) {
                console.warn('[AI] Не удалось сохранить историю:', err);
            } finally {
                this._savingHistory = null;
            }
        })();
        return this._savingHistory;
    }

    async _refreshHistoryList() {
        if (!this.historyEnabled || !this.historyStore) return;
        try {
            const items = this.historyGroupByNamespace
                ? await this.historyStore.listAll()
                : await this.historyStore.list(this.historyNamespace);
            this.panel.renderHistoryList(items, this.historyId, {
                groupByNamespace: this.historyGroupByNamespace,
                currentNamespace: this.historyNamespace,
                currentProjectName: this.historyProjectName
            });
        } catch (err) {
            console.warn('[AI] Не удалось прочитать историю:', err);
        }
    }

    async listConversations() {
        if (!this.historyEnabled || !this.historyStore) return [];
        return this.historyStore.list(this.historyNamespace);
    }

    async setHistoryGrouping(enabled) {
        const value = !!enabled;
        if (this.historyGroupByNamespace === value) return;
        this.historyGroupByNamespace = value;
        this.panel.setHistoryGrouping(value);
        await this._initHistory();
    }

    async newChat() {
        if (this._sending) {
            this.stop();
            await this._waitForIdle();
        }
        await this.saveHistory({ touch: false });
        this.historyId = null;
        this.historyCreatedAt = null;
        this.historyUpdatedAt = null;
        this._clearChat();
        await this._refreshHistoryList();
    }

    async openConversation(id, namespace = this.historyNamespace) {
        if (!this.historyEnabled || !this.historyStore || !id) return;
        if (namespace !== this.historyNamespace) {
            if (typeof this.historyOnOpenNamespace === 'function') {
                const conversation = await this.historyStore.load(namespace, id);
                if (!conversation) return;
                await this.historyOnOpenNamespace({
                    namespace,
                    id,
                    projectUid: conversation.projectUid || null,
                    projectName: conversation.projectName || ''
                });
            }
            return;
        }
        if (id === this.historyId) return;
        // Не переключаемся посреди стрима: останавливаем и ждём завершения хода.
        if (this._sending) {
            this.stop();
            await this._waitForIdle();
        }
        await this.saveHistory({ touch: false });
        const conversation = await this.historyStore.load(namespace, id);
        if (!conversation) return;

        this.messages = Array.isArray(conversation.messages)
            ? JSON.parse(JSON.stringify(conversation.messages))
            : [];
        this.historyId = conversation.id;
        this.historyCreatedAt = conversation.createdAt || Date.now();
        this.historyUpdatedAt = conversation.updatedAt || this.historyCreatedAt;
        this.attachments = [];
        this._attachmentSeq = 0;
        this.usage = emptyUsageStats();
        this._compactNudged = false;
        this._uuidToAlias = new Map();
        this._aliasToUuid = new Map();
        this._aliasSeq = 0;
        this.panel.resetUsage();
        this.panel.setAttachments([]);
        this.panel.renderTranscript(conversation.display || []);
        await this._refreshHistoryList();
        this.panel.focusInput();
    }

    async deleteConversation(id, namespace = this.historyNamespace) {
        if (!this.historyEnabled || !this.historyStore || !id) return;
        if (namespace !== this.historyNamespace) {
            if (!(await this._confirm('Удалить выбранный диалог?', 'Удаление диалога'))) return;
            await this.historyStore.delete(namespace, id);
            await this._refreshHistoryList();
            return;
        }
        if (!(await this._confirm('Удалить выбранный диалог?', 'Удаление диалога'))) return;
        if (this._sending) {
            this.stop();
            await this._waitForIdle();
        }
        if (id === this.historyId) {
            this.historyId = null;
            this.historyCreatedAt = null;
            this.historyUpdatedAt = null;
            this._clearChat();
        }
        await this.historyStore.delete(this.historyNamespace, id);
        await this._refreshHistoryList();
    }

    async clearHistory() {
        if (!this.historyEnabled || !this.historyStore) return;
        const clearAll = this.historyGroupByNamespace
            && typeof this.historyStore.clearAll === 'function';
        const question = clearAll
            ? 'Очистить всю историю диалогов во всех проектах?'
            : 'Очистить историю текущего проекта?';
        if (!(await this._confirm(question, 'Очистка истории'))) return;
        if (this._sending) {
            this.stop();
            await this._waitForIdle();
        }
        if (clearAll) await this.historyStore.clearAll();
        else await this.historyStore.clear(this.historyNamespace);
        this.historyId = null;
        this.historyCreatedAt = null;
        this.historyUpdatedAt = null;
        this._clearChat();
        await this._refreshHistoryList();
    }

    async setHistoryNamespace(namespace, { migrateCurrent = false, projectName = '', projectUid = null } = {}) {
        if (!namespace || namespace === this.historyNamespace) return;
        if (this._sending) {
            this.stop();
            await this._waitForIdle();
        }
        const oldNamespace = this.historyNamespace;
        await this.saveHistory({ touch: false });
        this.historyProjectName = projectName || '';
        this.historyProjectUid = projectUid || null;

        if (migrateCurrent && this.historyId && this.historyStore) {
            try {
                const oldId = this.historyId;
                const conversation = await this.historyStore.load(oldNamespace, oldId);
                if (conversation) {
                    const migrated = {
                        ...conversation,
                        id: createHistoryId(),
                        namespace
                    };
                    await this.historyStore.save(migrated);
                    await this.historyStore.delete(oldNamespace, oldId);
                    this.historyNamespace = namespace;
                    this.historyId = migrated.id;
                    this.historyCreatedAt = migrated.createdAt;
                    this.historyUpdatedAt = migrated.updatedAt;
                    await this._initHistory();
                    return;
                }
            } catch (err) {
                console.warn('[AI] Не удалось перенести историю в проект:', err);
            }
        }

        this.historyNamespace = namespace;
        this.historyId = null;
        this.historyCreatedAt = null;
        this.historyUpdatedAt = null;
        this._clearChat();
        await this._initHistory({ autoOpen: true });
    }

    /** Очистить историю проекта без диалога подтверждения. */
    async clearHistoryNamespace(namespace) {
        if (!this.historyEnabled || !this.historyStore || !namespace) return;
        await this.historyStore.clear(namespace);
        if (namespace === this.historyNamespace) await this._refreshHistoryList();
    }

    async _confirm(text, title) {
        const confirm = this.editor && this.editor.confirm;
        if (typeof confirm === 'function') return !!(await confirm(text, title));
        return typeof window !== 'undefined' ? window.confirm(text) : false;
    }

    /** Перевод строки интерфейса (русский — исходный язык). */
    _translate(text) {
        return this.editor.translator?.translateDynamic(text) || text;
    }

    /** Техническое имя и человеческое название инструмента для чата. */
    _toolInfo(name) {
        if (name === COMPACT_TOOL_NAME) return { name, title: this._translate('Сжимаю контекст') };
        const tool = this.editor.mcpManager
            && this.editor.mcpManager.tools.find(item => item.name === name);
        const title = tool?.title || name;
        return {
            name,
            title: this._translate(title)
        };
    }

    _openAITools() {
        const mcp = this.editor.mcpManager;
        if (!mcp || !Array.isArray(mcp.tools)) return [COMPACT_TOOL];

        const toOpenAI = (tool) => ({
            type: 'function',
            function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.inputSchema
            }
        });

        const role = getRole(this.roleId);
        let tools;
        if (typeof mcp.listTools === 'function') {
            tools = mcp.listTools(role);
        } else if (Array.isArray(role.tools)) {
            tools = mcp.tools.filter((tool) => role.tools.includes(tool.name));
        } else {
            const active = new Set((mcp._getActiveTools ? mcp._getActiveTools() : mcp.tools)
                .map((tool) => tool.name));
            tools = mcp.tools.filter((tool) => active.has(tool.name));
        }

        return [...tools.map(toOpenAI), COMPACT_TOOL];
    }

    /** Инструмент только читает: подтверждение не нужно. */
    _isReadOnlyTool(name) {
        const mcp = this.editor.mcpManager;
        if (mcp && typeof mcp.isReadOnly === 'function') return mcp.isReadOnly(name);
        const tool = mcp && Array.isArray(mcp.tools)
            ? mcp.tools.find((item) => item.name === name)
            : null;
        return !!(tool && tool.readOnly);
    }

    /**
     * Короткий псевдоним для UUID: o1, o2, … — один на чат.
     *
     * 36-символьный UUID модели тяжело скопировать без ошибки (одна буква не та —
     * и «объект не найден»), и он дороже по токенам. Внутри инструментов работаем
     * с настоящими UUID, а наружу отдаём короткие псевдонимы.
     */
    _aliasFor(uuid) {
        if (!this._uuidToAlias) {
            this._uuidToAlias = new Map();
            this._aliasToUuid = new Map();
            this._aliasSeq = 0;
        }
        const key = String(uuid).toLowerCase();
        const known = this._uuidToAlias.get(key);
        if (known) return known;

        const alias = 'o' + (++this._aliasSeq);
        this._uuidToAlias.set(key, alias);
        this._aliasToUuid.set(alias, key);
        return alias;
    }

    /** Заменяет все UUID в тексте результата на псевдонимы. */
    _shortenUuids(text) {
        if (typeof text !== 'string' || !text) return text;
        return text.replace(
            /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
            (uuid) => this._aliasFor(uuid)
        );
    }

    /** Разворачивает псевдонимы в аргументах обратно в полные UUID. */
    _expandAliases(value) {
        if (!this._aliasToUuid) return value;
        if (typeof value === 'string') {
            const exact = this._aliasToUuid.get(value);
            if (exact) return exact;

            // Псевдоним с суффиксом: "o3:origin" → "<plane-uuid>:origin".
            // _shortenUuids() режет UUID по границе слова и оставляет суффикс,
            // поэтому якорь плоскости приходил в инструменты как "oN:origin"
            // и ограничения на него молча отклонялись.
            const suffixed = /^(o\d+)(:.*)$/.exec(value);
            if (suffixed) {
                const base = this._aliasToUuid.get(suffixed[1]);
                if (base) return base + suffixed[2];
            }
            return value;
        }
        if (Array.isArray(value)) return value.map((item) => this._expandAliases(item));
        if (value && typeof value === 'object') {
            const out = {};
            for (const [key, item] of Object.entries(value)) out[key] = this._expandAliases(item);
            return out;
        }
        return value;
    }

    /**
     * Для показа пользователю: псевдонимы (o1, o2) заменяем на имена объектов.
     * В историю для модели уходят именно псевдонимы — их она и цитирует.
     */
    _humanizeAliases(text) {
        if (typeof text !== 'string' || !text || !this._aliasToUuid) return text;
        const model = this.editor && this.editor.parametricModel;
        return text.replace(/\bo\d+\b/g, (alias) => {
            const uuid = this._aliasToUuid.get(alias);
            if (!uuid) return alias;
            const obj = model ? model.object3d(uuid) : null;
            if (!obj) return alias;
            // Имя хранится в userData (obj.name у мешей обычно пустой).
            const label = obj.name || (obj.userData && obj.userData.name) || '';
            return label ? `«${label}»` : alias;
        });
    }

    /**
     * Умеет ли текущая модель смотреть картинки.
     *
     * Нужно, чтобы передавать ей рендеры: без этого модель отвечает «я не вижу
     * изображений», хотя vision у неё есть — просто ей ничего не прислали.
     * Сначала доверяем факту (пользователь уже прикладывал картинку), затем
     * спрашиваем LM Studio о типе модели, иначе считаем, что не умеет.
     */
    /** Есть ли в истории изображения (image_url). */
    _hasImageMessages(messages) {
        return (messages || []).some((message) => Array.isArray(message.content)
            && message.content.some((part) => part.type === 'image_url'));
    }

    /**
     * Убирает изображения из истории.
     *
     * Картинки отправляем всем провайдерам без угадывания: понимает их API или
     * нет — знает только он. Если запрос упал именно из-за изображений, этот
     * метод готовит повтор без них.
     */
    _stripImageMessages(messages) {
        return (messages || []).map((message) => {
            if (!Array.isArray(message.content)) return message;
            const texts = message.content
                .filter((part) => part.type === 'text')
                .map((part) => part.text)
                .join('\n');
            const images = message.content.filter((part) => part.type === 'image_url').length;
            const note = images ? `\n[изображений: ${images} — провайдер их не принимает]` : '';
            return { ...message, content: texts + note };
        });
    }

    /** Похоже ли сообщение об ошибке на «не принимаю изображения». */
    _looksLikeImageError(message) {
        return /image|vision|multimodal|content.{0,12}type|unsupported.{0,20}content/i
            .test(String(message || ''));
    }

    /** MCP-ответ { content:[{type,text}] } → чистый текст для модели. */
    _extractToolResultText(result) {
        if (!result) return 'ok';
        if (typeof result === 'string') return result;

        if (Array.isArray(result.content)) {
            const texts = result.content
                .filter((part) => part.type === 'text' && typeof part.text === 'string')
                .map((part) => part.text)
                .join('\n\n');
            if (texts) return (result.isError ? '❌ ' : '') + texts;

            const images = result.content.filter((part) => part.type === 'image');
            if (images.length > 0) {
                return `[получено изображений: ${images.length} — они уже показаны пользователю]`;
            }
        }

        try {
            return JSON.stringify(result);
        } catch (_) {
            return String(result);
        }
    }
}

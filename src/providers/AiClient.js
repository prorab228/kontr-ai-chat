/**
 * AiClient.js — единая точка обращения к LLM для UI.
 *
 * Транспорт выбирается по окружению:
 *   • десктоп → IPC в main-процесс (ключи, OAuth, сертификаты, без CORS);
 *   • веб     → прямой fetch к провайдеру (ключ хранится в браузере).
 *
 * Формат один для всех: OpenAI Chat Completions. Ответ всегда приводится
 * к { content, toolCalls: [{ id, name, args }], usage }.
 */

import { loadAiSettings, getCachedModels, getCachedModelLabels, getCachedModelContext, setCachedModels } from './settings.js';
import { createKeyStorage } from './keyStorage.js';
import { jsonrepair } from '../lib/jsonrepair/index.js';

const CATALOG_URL = new URL('./providers.json', import.meta.url).href;
const CUSTOM_MODELS_KEY = 'ai_custom_models';

/**
 * Каталог + провайдеры хоста. Хостовый провайдер с тем же id переопределяет
 * каталожный, новый — добавляется в конец. Так приложение может держать своего
 * провайдера (например, API КонтрCAD) вне публичного каталога.
 */
export function mergeProviders(base, extra) {
    const baseList = (base || []).filter((provider) => provider && provider.id);
    const extraList = (extra || []).filter((provider) => provider && provider.id);
    const extraById = new Map(extraList.map((provider) => [provider.id, provider]));
    const baseIds = new Set(baseList.map((provider) => provider.id));
    const result = [];

    // Провайдеры, которых нет в публичном каталоге, идут первыми: обычно это
    // основной API продукта (например, API КонтрCAD).
    for (const provider of extraById.values()) {
        if (!baseIds.has(provider.id)) result.push(provider);
    }
    for (const provider of baseList) {
        result.push(extraById.has(provider.id)
            ? { ...provider, ...extraById.get(provider.id) }
            : provider);
    }
    return result;
}

function readJSON(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
        return fallback;
    }
}

function isLocalUrl(url) {
    const value = String(url || '');
    if (/localhost|127\.0\.0\.1|\[::1\]|\.local\b/i.test(value)) return true;
    // Частные диапазоны: 10/8, 172.16/12, 192.168/16
    if (/\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value)) return true;
    return false;
}

/** .../chat/completions → .../models (для «своего» API) */
export function deriveModelsUrl(baseUrl) {
    const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!clean) return '';
    if (/\/chat\/completions$/i.test(clean)) return clean.replace(/\/chat\/completions$/i, '/models');
    // Пользователь мог указать только базовый путь (.../v1) — список моделей
    // у OpenAI-совместимых серверов лежит рядом с chat/completions.
    return `${clean}/models`;
}

function parseArguments(value, toolName = '', finishReason = null) {
    if (value == null || value === '') return {};
    if (typeof value === 'object') return value;

    const text = String(value);
    if (!text.trim()) return {};
    const label = toolName ? ` «${toolName}»` : '';

    const toObject = (source) => {
        const parsed = JSON.parse(source);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
        throw new Error('ожидался JSON-объект');
    };

    try {
        return toObject(text);
    } catch (firstError) {
        // Обрыв по лимиту токенов лечить нельзя: jsonrepair может «дорисовать»
        // скобки, и в инструмент уйдёт молча неполный набор данных.
        if (finishReason === 'length') {
            throw new Error(
                `Ответ модели оборван лимитом токенов: аргументы${label} — неполный JSON. ` +
                'Увеличьте лимит токенов в настройках ИИ или разбейте задачу на части.'
            );
        }
        try {
            const parsed = toObject(jsonrepair(text));
            console.warn(`[AI] Аргументы инструмента${label} были некорректным JSON и восстановлены.`);
            return parsed;
        } catch (repairError) {
            throw new Error(
                `Модель вернула невалидный JSON в аргументах${label}: ` +
                `${repairError?.message || firstError?.message || 'ошибка разбора'}. ` +
                'Попробуйте повторить запрос или выбрать другую модель.'
            );
        }
    }
}

/** Известные слова в id моделей — чтобы не было «Deepseek» и «Gpt». */
const MODEL_WORDS = {
    deepseek: 'DeepSeek',
    gigachat: 'GigaChat',
    qwen: 'Qwen',
    llama: 'Llama',
    gpt: 'GPT',
    oss: 'OSS',
    mistral: 'Mistral',
    codestral: 'Codestral',
    gemini: 'Gemini',
    claude: 'Claude',
    openai: 'OpenAI',
    grok: 'Grok',
    nvidia: 'NVIDIA',
    meta: 'Meta',
    phi: 'Phi',
    free: 'free'
};

/**
 * Человеческая подпись из технического id, если готовой нет:
 *   deepseek-v4-pro      → DeepSeek V4 Pro
 *   qwen2.5-coder:7b     → Qwen2.5 Coder 7B
 *   vendor/model:free    → Model · free
 */
function humanizeModelId(id) {
    let text = String(id || '');
    text = text.replace(/^[a-z0-9_.-]+\//i, '');
    text = text.replace(/:free\b/gi, ' · free');
    text = text.replace(/:(\d+(?:\.\d+)?)b\b/gi, ' $1B');
    text = text.replace(/[-_]+/g, ' ').trim();
    text = text.replace(/\b(\d+(?:\.\d+)?)b\b/gi, (match, size) => `${size}B`);

    return text.replace(/[a-z][a-z0-9.]*/gi, (word) => {
        const mapped = MODEL_WORDS[word.toLowerCase()];
        if (mapped) return mapped;
        return word.charAt(0).toUpperCase() + word.slice(1);
    });
}

/** Признаки «сильной» и «лёгкой» модели в названии — для выбора по умолчанию. */
const MODEL_STRENGTH = [
    [/ultra/i, 4],
    [/(max|opus|large)/i, 3],
    [/(pro|sonnet)/i, 2]
];
const AVOID_IN_NAME = /(mini|small|lite|flash|nano|turbo|embed|vision|audio|realtime|guard)/i;

function scoreModelName(model) {
    let score = 0;
    if (AVOID_IN_NAME.test(model)) score -= 10;

    let strength = 0;
    for (const [pattern, weight] of MODEL_STRENGTH) {
        if (pattern.test(model)) strength = Math.max(strength, weight);
    }
    score += strength * 5;

    const version = /(\d+(?:\.\d+)?)/.exec(model);
    if (version) score += Math.min(parseFloat(version[1]), 9) / 10;
    return score;
}

/** Ответ OpenAI-совместимого API → внутренний вид. */
function normalizeResponse(data) {
    const choice = (data && data.choices && data.choices[0]) || {};
    const message = choice.message || {};

    let content = message.content;
    if (Array.isArray(content)) {
        content = content.map((part) => (typeof part === 'string' ? part : (part && part.text) || '')).join('');
    }
    if (typeof content !== 'string') content = '';

    // Reasoning-модели (Gemma 4, Qwen3, gpt-oss и др.) кладут «размышления»
    // в отдельное поле. Без него ответ выглядит пустым, пока модель думает.
    let reasoning = message.reasoning_content !== undefined ? message.reasoning_content : message.reasoning;
    if (Array.isArray(reasoning)) {
        reasoning = reasoning.map((part) => (typeof part === 'string' ? part : (part && part.text) || '')).join('');
    }
    if (typeof reasoning !== 'string') reasoning = '';

    const finishReason = choice.finish_reason || null;
    const toolCalls = [];
    for (const call of message.tool_calls || []) {
        if (!call || !call.function || !call.function.name) continue;
        toolCalls.push({
            id: call.id || ('call_' + Math.random().toString(36).slice(2)),
            name: call.function.name,
            args: parseArguments(call.function.arguments, call.function.name, finishReason)
        });
    }

    return { content, reasoning, toolCalls, usage: data.usage || null, finishReason };
}

/** Модели не для чата (эмбеддинги, распознавание речи и т.п.) — в списке не нужны. */
const NON_CHAT_MODEL = /(embed|whisper|tts|asr|dall-?e|moderation|rerank|bge|clip|stable-diffusion)/i;

function onlyChatModels(models) {
    return (models || []).filter((name) => typeof name === 'string' && name && !NON_CHAT_MODEL.test(name));
}

/**
 * Окно контекста из метаданных модели, если провайдер его прислал.
 * Не привязано к именам провайдеров: ищем числовое поле с context/ctx,
 * max_model_len, max_input_tokens и т.п., в том числе во вложенных объектах.
 */
export function contextWindowFromItem(item) {
    const KEY = /(context|ctx|max_model|max_input|input_token|prompt_token)/i;

    const visit = (value, depth) => {
        if (!value || typeof value !== 'object' || depth > 3) return null;
        for (const [key, raw] of Object.entries(value)) {
            if (KEY.test(key)) {
                const number = Number(raw);
                if (Number.isFinite(number) && number > 0) return Math.floor(number);
            }
            if (raw && typeof raw === 'object') {
                const nested = visit(raw, depth + 1);
                if (nested) return nested;
            }
        }
        return null;
    };

    return visit(item, 0);
}

/**
 * Разбирает ответ /models в список id и карту подписей.
 * Подпись берём из name/display_name/label, если сервер её прислал.
 */
function parseModelItems(list) {
    const models = [];
    const labels = {};
    const contextWindows = {};

    for (const item of Array.isArray(list) ? list : []) {
        let id = null;
        let label = '';

        if (typeof item === 'string') {
            id = item;
        } else if (item && typeof item === 'object') {
            id = item.id || item.model || item.slug || item.name;
            label = item.display_name || item.label || (item.id && item.name !== item.id ? item.name : '');
        }

        if (typeof id !== 'string' || !id) continue;
        if (!models.includes(id)) models.push(id);

        const clean = typeof label === 'string' ? label.trim() : '';
        if (clean && clean !== id) labels[id] = clean;

        const contextWindow = contextWindowFromItem(item);
        if (contextWindow) contextWindows[id] = contextWindow;
    }

    return { models, labels, contextWindows };
}

export class AiClient {
    constructor(options = {}) {
        this.providers = [];
        this._extraProviders = Array.isArray(options.providers) ? options.providers : [];
        this._byId = new Map();
        this._loaded = null;
        this._keys = { secure: false, has: {} };
        this._controller = null;
        this.keyStorage = createKeyStorage(this.isDesktop);
        this._tokenProvider = null;
    }

    /** Десктоп определяется по наличию ИИ-моста из preload.js. */
    get isDesktop() {
        return !!(globalThis.electronAPI && globalThis.electronAPI.ai
            && typeof globalThis.electronAPI.ai.chat === 'function');
    }

    async load() {
        if (!this._loaded) {
            this._loaded = (async () => {
                const response = await fetch(CATALOG_URL, { cache: 'no-store' });
                if (!response.ok) throw new Error(`Не удалось загрузить каталог провайдеров (HTTP ${response.status})`);
                const data = await response.json();
                const base = (data.providers || []).filter((provider) => !provider.hidden);
                this.providers = mergeProviders(base, this._extraProviders);
                this._byId = new Map(this.providers.map((provider) => [provider.id, provider]));
                return this.providers;
            })().catch((err) => {
                this._loaded = null;
                throw err;
            });
        }
        return this._loaded;
    }

    get(id) {
        return this._byId.get(id) || null;
    }

    /** Окно контекста, если провайдер прислал его в /models. */
    contextWindowFor(providerId, model) {
        const value = Number(getCachedModelContext(providerId, model));
        return Number.isFinite(value) && value > 0 ? value : null;
    }

    /**
     * Провайдер JWT (API КонтрCAD): колбэк возвращает access-токен,
     * force=true — принудительно обновить перед повтором после 401.
     */
    setTokenProvider(provider) {
        this._tokenProvider = provider;
    }

    async _token(force = false) {
        if (!this._tokenProvider) throw new Error('Войдите в аккаунт КонтрCAD');
        const token = await this._tokenProvider(force);
        if (!token) throw new Error('Войдите в аккаунт КонтрCAD');
        return token;
    }

    /** Список для селектора: в вебе провайдеры «только десктоп» недоступны. */
    availableProviders() {
        return this.providers.map((provider) => {
            const proxyOnly = provider.transport === 'proxy';
            const disabled = !this.isDesktop && proxyOnly;
            return {
                id: provider.id,
                label: provider.label,
                disabled,
                comingSoon: provider.comingSoon === true
            };
        });
    }

    /** Можно ли работать с провайдером в текущем окружении (веб/десктоп). */
    isUsable(provider) {
        if (!provider) return false;
        if (this.isDesktop) return true;
        return provider.transport !== 'proxy';
    }

    /**
     * Модели провайдера приходят из его API (/models) и кэшируются на сутки.
     * Статического списка нет: без ключа или без сети список пуст.
     * Пользователь может добавить модель вручную — она живёт в custom-списке.
     */
    modelsFor(providerId) {        if (!this.get(providerId)) return [];

        const custom = this.customModelsFor(providerId);
        const cached = getCachedModels(providerId) || [];
        const all = [...cached, ...custom];

        return [...new Set(all.filter((model) => typeof model === 'string' && model && !NON_CHAT_MODEL.test(model)))];
    }

    customModelsFor(providerId) {
        return readJSON(CUSTOM_MODELS_KEY, {})[providerId] || [];
    }

    /** Обновляет списки моделей там, где кэш устарел или отсутствует. */
    async refreshModelsIfStale(providerIds) {
        const refreshed = [];

        for (const providerId of providerIds) {
            const provider = this.get(providerId);
            if (!provider) continue;
            if (provider.comingSoon) continue;
            if (!this.isUsable(provider)) continue;
            if (!this.modelsUrlFor(provider)) continue;
            if (getCachedModels(providerId)) continue; // кэш ещё свежий

            try {
                const result = await this.listModels(providerId);
                if (result && result.ok) refreshed.push(providerId);
            } catch (_) {
                // Нет ключа, нет сети или провайдер молчит — список останется пустым.
            }
        }

        return refreshed;
    }

    addCustomModel(providerId, model) {
        const all = readJSON(CUSTOM_MODELS_KEY, {});
        all[providerId] = all[providerId] || [];
        if (!all[providerId].includes(model)) all[providerId].push(model);
        localStorage.setItem(CUSTOM_MODELS_KEY, JSON.stringify(all));
        return this.modelsFor(providerId);
    }

    /**
     * Человеческая подпись модели: в API уходит id (deepseek-v4-pro),
     * пользователю показываем «DeepSeek V4 Pro». Новые модели не требуют
     * правок каталога — подпись генерируется из id.
     */
    labelFor(providerId, model) {
        if (!model) return '';
        const labels = getCachedModelLabels(providerId);
        return (labels[model] || humanizeModelId(model));
    }

    /** Модель по умолчанию: самая «сильная» из доступных по названию. */
    pickModel(providerId) {
        const models = this.modelsFor(providerId);
        if (!models.length) return '';

        let best = models[0];
        let bestScore = -Infinity;
        for (const model of models) {
            const score = scoreModelName(model);
            if (score > bestScore) {
                bestScore = score;
                best = model;
            }
        }
        return best;
    }

    removeCustomModel(providerId, model) {
        const all = readJSON(CUSTOM_MODELS_KEY, {});
        all[providerId] = (all[providerId] || []).filter((item) => item !== model);
        localStorage.setItem(CUSTOM_MODELS_KEY, JSON.stringify(all));
        return this.modelsFor(providerId);
    }

    // ------------------------------------------------------------------
    //  Ключи: всё различие веба и десктопа спрятано в keyStorage
    // ------------------------------------------------------------------
    async refreshKeys() {
        try {
            this._keys = await this.keyStorage.status(this.providers.map((provider) => provider.id));
        } catch (err) {
            console.warn('[AiClient] Не удалось получить статус ключей:', err.message);
            this._keys = { secure: false, has: {} };
        }
        return this._keys;
    }

    keysInfo() {
        return this._keys;
    }

    hasKey(providerId) {
        return !!this._keys.has[providerId];
    }

    /** Значение ключа доступно только в вебе: на десктопе оно не покидает main. */
    _key(providerId) {
        return this.keyStorage.get(providerId) || '';
    }

    async setKey(providerId, key) {
        const saved = await this.keyStorage.set(providerId, key);
        if (saved && saved.persisted === false) {
            console.warn(`[AI] Ключ ${providerId} не записан на диск: ${saved.persistError}. ` +
                'Он работает до перезапуска приложения.');
        }
        return await this.refreshKeys();
    }

    async deleteKey(providerId) {
        await this.keyStorage.remove(providerId);
        return await this.refreshKeys();
    }

    async testKey(providerId, key) {
        const provider = this.get(providerId);
        if (!provider) throw new Error(`Провайдер «${providerId}» не найден`);

        // API КонтрCAD: ключа нет, проверяем доступ по JWT.
        if (provider.auth === 'bearer-jwt') {
            const url = this.modelsUrlFor(provider);
            if (!url) throw new Error('Шлюз не отдаёт список моделей');

            const request = (token) => fetch(url, {
                headers: this._authHeaders(provider, token),
                signal: AbortSignal.timeout(20000)
            }).catch((err) => {
                throw new Error(`Не удалось проверить доступ: ${err.message}. Возможно, браузер блокирует запрос (CORS).`);
            });

            let response = await request(await this._token());
            if (response.status === 401) response = await request(await this._token(true));
            if (!response.ok) throw new Error(`Доступ к API КонтрCAD: HTTP ${response.status}`);

            const data = await response.json();
            const list = Array.isArray(data.data) ? data.data : null;
            return { ok: true, detail: list ? `Доступ есть, моделей: ${list.length}` : 'Доступ есть' };
        }

        if (this.isDesktop) {
            return globalThis.electronAPI.ai.testKey(providerId, key || '', this._customBaseUrl());
        }

        // Веб: проверяем запросом списка моделей, если провайдер его отдаёт.
        if (provider.auth === 'none') return { ok: true, detail: 'Ключ не требуется' };
        const url = this.modelsUrlFor(provider);
        if (!url) return { ok: true, detail: 'Проверка недоступна — сохраните ключ и отправьте сообщение' };

        const response = await fetch(url, {
            headers: this._authHeaders(provider, key || this._key(providerId)),
            signal: AbortSignal.timeout(20000)
        }).catch((err) => {
            throw new Error(`Не удалось проверить ключ: ${err.message}. Возможно, браузер блокирует запрос (CORS).`);
        });
        if (!response.ok) throw new Error(`Проверка ключа: HTTP ${response.status}`);
        const data = await response.json();
        const list = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : null);
        return { ok: true, detail: list ? `Ключ рабочий, моделей: ${list.length}` : 'Ключ рабочий' };
    }

    // ------------------------------------------------------------------
    //  Список моделей
    // ------------------------------------------------------------------
    async listModels(providerId) {
        const provider = this.get(providerId);
        if (!provider) throw new Error(`Провайдер «${providerId}» не найден`);
        if (!this.isUsable(provider)) {
            throw new Error(`${provider.label} работает только в десктопной версии КонтрCAD.`);
        }
        if (provider.comingSoon) {
            throw new Error(`${provider.label} скоро появится.`);
        }

        let result;
        if (provider.auth === 'bearer-jwt') {
            const url = this.modelsUrlFor(provider);
            if (!url) throw new Error('Этот провайдер не отдаёт список моделей');

            const request = (token) => fetch(url, {
                headers: this._authHeaders(provider, token),
                signal: AbortSignal.timeout(20000)
            }).catch((err) => {
                throw new Error(`Список моделей недоступен: ${err.message} (вероятно, CORS)`);
            });

            let response = await request(await this._token());
            if (response.status === 401) response = await request(await this._token(true));
            if (!response.ok) throw new Error(`Список моделей: HTTP ${response.status}`);

            const data = await response.json();
            const list = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : data);
            const parsed = parseModelItems(list);
            result = {
                ok: true,
                models: parsed.models,
                labels: parsed.labels,
                contextWindows: parsed.contextWindows,
                detail: `Моделей: ${parsed.models.length}`
            };
        } else if (this.isDesktop) {
            result = await globalThis.electronAPI.ai.models(providerId, this._customBaseUrl());
        } else {
            const url = this.modelsUrlFor(provider);
            if (!url) throw new Error('Этот провайдер не отдаёт список моделей');

            const response = await fetch(url, {
                headers: this._authHeaders(provider, this._key(providerId)),
                signal: AbortSignal.timeout(20000)
            }).catch((err) => {
                throw new Error(`Список моделей недоступен: ${err.message} (вероятно, CORS)`);
            });
            if (!response.ok) throw new Error(`Список моделей: HTTP ${response.status}`);

            const data = await response.json();
            const list = Array.isArray(data.data) ? data.data : (Array.isArray(data.models) ? data.models : data);
            const parsed = parseModelItems(list);
            result = {
                ok: true,
                models: parsed.models,
                labels: parsed.labels,
                contextWindows: parsed.contextWindows,
                detail: `Моделей: ${parsed.models.length}`
            };
        }

        if (result && Array.isArray(result.models) && result.models.length) {
            result.contextWindows = result.contextWindows && typeof result.contextWindows === 'object'
                ? result.contextWindows
                : {};
            const chatModels = onlyChatModels(result.models);
            const kept = new Set(chatModels);
            const source = result.labels || getCachedModelLabels(providerId);
            const labels = Object.fromEntries(
                Object.entries(source).filter(([id, label]) => kept.has(id) && label)
            );
            const contextWindows = Object.fromEntries(
                Object.entries(result.contextWindows).filter(([id, value]) => kept.has(id) && value)
            );
            result = { ...result, models: chatModels, labels, contextWindows, detail: `Моделей: ${chatModels.length}` };
            if (chatModels.length) setCachedModels(providerId, chatModels, labels, contextWindows);
        }
        return result;
    }

    modelsUrlFor(provider) {
        if (provider.id === 'custom') {
            return deriveModelsUrl(loadAiSettings().customBaseUrl);
        }
        // У всех провайдеров список моделей — тот же путь, что и чат, но /models
        return deriveModelsUrl(provider.baseUrl);
    }

    /** Локальный провайдер: Ollama, LM Studio, свой localhost/LAN-сервер. */
    isLocalProvider(provider) {
        if (!provider) return false;
        if (provider.local === true) return true;
        const url = provider.id === 'custom' ? this._customBaseUrl() : provider.baseUrl;
        return isLocalUrl(url);
    }

    /** Адрес публичного статуса шлюза: .../chat/completions → .../status */
    statusUrlFor(provider) {
        return String(provider && provider.baseUrl || '')
            .replace(/\/chat\/completions\/?$/i, '/status');
    }

    /**
     * Спрашивает у шлюза, готов ли API КонтрCAD.
     * В каталоге он по умолчанию «скоро»; сервер снимает флаг, когда
     * включён ИИ и настроены модель/ключи. Недоступен — остаётся «скоро».
     *
     * Без собственного кэша: повторные запросы сглаживает HTTP-кэш
     * (сервер отдаёт Cache-Control: public, max-age=60).
     */
    async refreshPublicStatus() {
        const provider = this.get('kontrcad');
        if (!provider) return false;

        const url = this.statusUrlFor(provider);
        if (!url) return false;

        try {
            const response = await fetch(url);
            if (!response.ok) return false;
            const data = await response.json();
            if (typeof data.ready === 'boolean') {
                provider.comingSoon = !data.ready;
                return data.ready;
            }
        } catch (_) { /* офлайн или CORS — оставляем «скоро» */ }

        return false;
    }

    _customBaseUrl() {
        return loadAiSettings().customBaseUrl || '';
    }

    // ------------------------------------------------------------------
    //  Вызов модели
    // ------------------------------------------------------------------
    _buildPayload({ providerId, model, messages, system, tools, params }) {
        const payload = { providerId, model, messages, system, tools, params };
        const provider = this.get(providerId);
        if (provider && provider.id === 'custom') payload.baseUrl = this._customBaseUrl();
        return payload;
    }

    async chat({ providerId, model, messages, system, tools, params }) {
        const provider = this.get(providerId);
        if (!provider) throw new Error(`Провайдер «${providerId}» не найден`);
        if (!model) throw new Error('Не выбрана модель');

        // API КонтрCAD ходит по JWT из рендерера: main-прокси про токен не знает
        if (this.isDesktop && provider.auth !== 'bearer-jwt') {
            return await globalThis.electronAPI.ai.chat(
                this._buildPayload({ providerId, model, messages, system, tools, params })
            );
        }

        if (provider.transport === 'proxy') {
            throw new Error(`${provider.label} работает только в десктопной версии КонтрCAD (OAuth и российские сертификаты).`);
        }

        return await this._directChat({ provider, model, messages, system, tools, params });
    }

    /**
     * Потоковый вызов. onDelta({ type:'text', text }) вызывается по мере
     * поступления текста; возвращает обычный нормализованный ответ.
     */
    async chatStream({ providerId, model, messages, system, tools, params, onDelta }) {
        const provider = this.get(providerId);
        if (!provider) throw new Error(`Провайдер «${providerId}» не найден`);
        if (!model) throw new Error('Не выбрана модель');

        if (this.isDesktop && provider.auth !== 'bearer-jwt') {
            return await globalThis.electronAPI.ai.chatStream(
                this._buildPayload({ providerId, model, messages, system, tools, params }),
                onDelta
            );
        }

        if (provider.transport === 'proxy') {
            throw new Error(`${provider.label} работает только в десктопной версии КонтрCAD.`);
        }

        return await this._directChatStream({ provider, model, messages, system, tools, params, onDelta });
    }

    abort() {
        if (this.isDesktop) {
            try { globalThis.electronAPI.ai.abort(); } catch (_) { /* ignore */ }
            return;
        }
        if (this._controller) {
            try { this._controller.abort(); } catch (_) { /* ignore */ }
        }
    }

    _authHeaders(provider, apiKey) {
        const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
        if ((provider.auth === 'bearer' || provider.auth === 'bearer-jwt') && apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
        } else if (provider.auth === 'api-key' && apiKey) {
            headers['api-key'] = apiKey;
        }
        for (const [name, value] of Object.entries(provider.extraHeaders || {})) {
            headers[name] = String(value).replace('{{origin}}', location.origin);
        }
        return headers;
    }

    _requestBody({ model, messages, system, tools, params }, stream) {
        const body = { model, messages: [], stream: !!stream };
        if (system) body.messages.push({ role: 'system', content: system });
        for (const message of messages) body.messages.push(message);
        if (tools && tools.length) {
            body.tools = tools;
            body.tool_choice = 'auto';
        }
        if (params) {
            if (params.temperature !== undefined) body.temperature = params.temperature;
            if (params.max_tokens !== undefined) body.max_tokens = params.max_tokens;
            if (params.top_p !== undefined) body.top_p = params.top_p;
            if (params.reasoning_effort !== undefined) body.reasoning_effort = params.reasoning_effort;
        }
        return body;
    }

    async _directChat({ provider, model, messages, system, tools, params }) {
        const isJwt = provider.auth === 'bearer-jwt';
        let apiKey = isJwt ? await this._token() : this._key(provider.id);
        if (!isJwt && provider.auth !== 'none' && !apiKey) {
            throw new Error(`Не задан ключ ${provider.label}. Откройте настройки ИИ (⚙).`);
        }

        const body = this._requestBody({ model, messages, system, tools, params }, false);
        const baseUrl = provider.id === 'custom' ? this._customBaseUrl() : provider.baseUrl;
        if (!baseUrl) throw new Error('Не задан URL API для своего провайдера');

        const send = (token) => fetch(baseUrl, {
            method: 'POST',
            headers: this._authHeaders(provider, token),
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(this._requestTimeoutMs())
        });

        let response;
        try {
            response = await send(apiKey);
            // Токен мог протухнуть — обновляем и повторяем один раз.
            if (response.status === 401 && isJwt) response = await send(await this._token(true));
        } catch (err) {
            throw this._networkError(provider, err);
        }

        if (!response.ok) throw await this._httpError(provider, response);

        const data = await response.json();
        return normalizeResponse(data);
    }

    async _directChatStream({ provider, model, messages, system, tools, params, onDelta }) {
        const isJwt = provider.auth === 'bearer-jwt';
        let apiKey = isJwt ? await this._token() : this._key(provider.id);
        if (!isJwt && provider.auth !== 'none' && !apiKey) {
            throw new Error(`Не задан ключ ${provider.label}. Откройте настройки ИИ (⚙).`);
        }

        const body = this._requestBody({ model, messages, system, tools, params }, true);
        // LM Studio (и другие OpenAI-совместимые локальные серверы) присылают
        // usage в streaming только по запросу; без этого финальный чанк
        // содержит только finish_reason, и телеметрия остаётся пустой.
        if (provider.id === 'custom') body.stream_options = { include_usage: true };
        const baseUrl = provider.id === 'custom' ? this._customBaseUrl() : provider.baseUrl;
        if (!baseUrl) throw new Error('Не задан URL API для своего провайдера');

        // Закрываем предыдущее соединение: если прошлый поток завис, он держит
        // слот у сервера и новый запрос просто ждёт (лимит параллельности).
        if (this._controller) {
            try { this._controller.abort(); } catch (_) { /* ignore */ }
            this._controller = null;
        }
        this._controller = new AbortController();
        const timeout = setTimeout(() => {
            try { this._controller.abort(); } catch (_) { /* ignore */ }
        }, this._requestTimeoutMs());

        const send = (token) => fetch(baseUrl, {
            method: 'POST',
            headers: this._authHeaders(provider, token),
            body: JSON.stringify(body),
            signal: this._controller.signal
        });

        let response;
        try {
            response = await send(apiKey);
            if (response.status === 401 && isJwt) response = await send(await this._token(true));
        } catch (err) {
            clearTimeout(timeout);
            if (err && err.name === 'AbortError') throw new Error('⏹ Остановлено');
            throw this._networkError(provider, err);
        }

        if (!response.ok) {
            clearTimeout(timeout);
            throw await this._httpError(provider, response);
        }

        const contentType = response.headers.get('content-type') || '';
        if (!contentType.includes('text/event-stream')) {
            clearTimeout(timeout);
            const data = await response.json();
            const normalized = normalizeResponse(data);
            if (normalized.reasoning) onDelta({ type: 'reasoning', text: normalized.reasoning });
            if (normalized.content) onDelta({ type: 'text', text: normalized.content });
            return normalized;
        }

        let content = '';
        let reasoning = '';
        let finishReason = null;
        let usage = null;
        const calls = new Map();

        try {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';

            const flush = () => {
                let index;
                while ((index = buffer.indexOf('\n')) >= 0) {
                    const raw = buffer.slice(0, index).replace(/\r$/, '');
                    buffer = buffer.slice(index + 1);
                    if (!raw.startsWith('data:')) continue;
                    const chunk = raw.slice(5).trim();
                    if (!chunk || chunk === '[DONE]') continue;

                    let data;
                    try { data = JSON.parse(chunk); } catch (_) { continue; }
                    if (data.error) {
                        // Ошибку движок присылает прямо в потоке (например,
                        // «request exceeds the available context size»).
                        throw new Error(typeof data.error === 'string'
                            ? data.error
                            : (data.error.message || 'Ошибка провайдера'));
                    }
                    if (data.usage) usage = data.usage;

                    const choice = data.choices && data.choices[0];
                    if (!choice) continue;
                    const delta = choice.delta || {};

                    const reasoningDelta = delta.reasoning_content !== undefined
                        ? delta.reasoning_content
                        : delta.reasoning;
                    if (typeof reasoningDelta === 'string' && reasoningDelta) {
                        reasoning += reasoningDelta;
                        onDelta({ type: 'reasoning', text: reasoningDelta });
                    }
                    if (typeof delta.content === 'string' && delta.content) {
                        content += delta.content;
                        onDelta({ type: 'text', text: delta.content });
                    }
                    for (const call of delta.tool_calls || []) {
                        const index2 = call.index == null ? 0 : call.index;
                        const current = calls.get(index2) || { id: '', name: '', args: '' };
                        if (call.id) current.id = call.id;
                        if (call.function && call.function.name) current.name = current.name || call.function.name;
                        if (call.function && call.function.arguments) current.args += call.function.arguments;
                        calls.set(index2, current);
                    }
                    if (choice.finish_reason) finishReason = choice.finish_reason;
                }
            };

            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                flush();
            }
            flush();
        } catch (err) {
            if (err && err.name === 'AbortError') throw new Error('⏹ Остановлено');
            throw err;
        } finally {
            clearTimeout(timeout);
            this._controller = null;
        }

        const toolCalls = [...calls.values()]
            .filter((call) => call.name)
            .map((call) => ({
                id: call.id || ('call_' + Math.random().toString(36).slice(2)),
                name: call.name,
                args: parseArguments(call.args, call.name, finishReason)
            }));

        return { content, reasoning, toolCalls, usage, finishReason };
    }

    /** Таймаут одного запроса из настроек (0 — без ограничения). */
    _requestTimeoutMs() {
        const seconds = Number(loadAiSettings().requestTimeoutSec);
        if (!isFinite(seconds) || seconds <= 0) return 24 * 60 * 60 * 1000; // фактически без лимита
        return seconds * 1000;
    }

    _networkError(provider, err) {
        if (err && err.name === 'TimeoutError') {
            return new Error(`${provider.label}: превышено время ожидания ответа`);
        }

        const url = provider.id === 'custom' ? this._customBaseUrl() : (provider.baseUrl || '');
        const hint = this.isDesktop
            ? 'Сервер не ответил по этому адресу: проверьте, что он запущен и порт открыт.'
            : 'Веб-версия не может достучаться до адреса (CORS или смешанный контент). ' +
              'Откройте десктопную версию КонтрCAD или включите CORS на сервере.';

        return new Error(
            `Не удалось подключиться к ${provider.label}` +
            (url ? ` — ${url}` : '') + '. ' + hint +
            ` (${err.message})`
        );
    }

    async _httpError(provider, response) {
        let detail = '';
        try {
            const text = await response.text();
            const data = JSON.parse(text);
            detail = (data.error && (data.error.message || data.error)) || data.message || text;
        } catch (_) { /* тело не JSON */ }

        let message = `${provider.label}: HTTP ${response.status}`;
        if (detail) message += ` — ${String(detail).slice(0, 500)}`;
        if (response.status === 401 || response.status === 403) message += '. Проверьте ключ доступа.';
        if (response.status === 429) message += '. Слишком много запросов — подождите.';
        if (response.status === 413) message += '. Слишком большое сообщение (вложения).';
        return new Error(message);
    }
}

// Чистые функции — используются тестами и менеджером
export { humanizeModelId, scoreModelName, parseArguments };

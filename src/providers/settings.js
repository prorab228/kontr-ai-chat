/**
 * settings.js — настройки ИИ-ассистента (общие для десктопа и веба).
 * Ключи здесь не хранятся: в десктопе они в safeStorage (main),
 * в вебе — в localStorage под ключом ai_key_<provider>.
 */

const SETTINGS_KEY = 'ai_settings';
const MODELS_CACHE_KEY = 'ai_models_cache_v3';
const MODELS_TTL_MS = 6 * 60 * 60 * 1000;

const AI_DEFAULTS = {
    temperature: 0.3,
    maxTokens: 0,
    stream: true,
    // Строка расхода токенов под чатом. Считается локально из usage
    // провайдера; галка в настройках позволяет её скрыть.
    showUsageBar: true,
    customBaseUrl: '',
    // Локальные модели отвечают медленно: 10 минут на ход и 10 минут на один
    // запрос им мало не будет, а 0 отключает лимит совсем.
    turnTimeoutMin: 10,
    requestTimeoutSec: 600,
    // Сколько запросов к модели в минуту можно отправлять.
    // Агент шлёт по запросу на каждый шаг, а провайдеры ограничивают частоту
    // (у GigaChat AI Studio — 25/мин, иначе шлюз отвечает 502/504).
    // 0 — без ограничения.
    requestsPerMinute: 20,
    // Глубина размышлений для провайдеров, которые это поддерживают (GigaChat).
    // off | low | medium | high. Пустая строка — параметр не отправлять.
    reasoningEffort: 'medium',
    // Режим групп инструментов:
    // add — только добавлять (по умолчанию: стабильнее prompt cache);
    // switch — заменять набор (меньше контекста для слабых моделей).
    groupMode: 'add'
};

/**
 * Приводит адрес своего сервера к полному пути chat/completions.
 *
 * Пользователи копируют из документации базовый адрес вида
 * `.../compatible-mode/v1` — без `/chat/completions`. Запрос уходил ровно
 * туда и сервер отвечал 404 («проверка ключа» и «список моделей» падали).
 */
export function normalizeChatCompletionsUrl(url) {
    const value = String(url || '').trim().replace(/\s+/g, '');
    if (!value) return '';
    const clean = value.replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(clean)) return clean;
    return `${clean}/chat/completions`;
}

export function loadAiSettings() {
    try {
        const raw = localStorage.getItem(SETTINGS_KEY);
        const data = raw ? JSON.parse(raw) : {};
        const merged = { ...AI_DEFAULTS, ...data };
        merged.customBaseUrl = normalizeChatCompletionsUrl(merged.customBaseUrl);
        if (!['switch', 'add'].includes(merged.groupMode)) merged.groupMode = 'add';
        return merged;
    } catch (_) {
        return { ...AI_DEFAULTS };
    }
}

export function saveAiSettings(patch) {
    const next = { ...loadAiSettings(), ...patch };
    if (next.customBaseUrl !== undefined) {
        next.customBaseUrl = normalizeChatCompletionsUrl(next.customBaseUrl);
    }
    try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch (_) { /* приватный режим — живём без сохранения */ }
    return next;
}

export function resetAiSettings() {
    try { localStorage.removeItem(SETTINGS_KEY); } catch (_) { /* ignore */ }
    return { ...AI_DEFAULTS };
}

/** Кэш списков моделей: провайдера дёргаем не чаще раза в сутки. */
export function getCachedModels(providerId) {
    try {
        const raw = localStorage.getItem(MODELS_CACHE_KEY);
        const all = raw ? JSON.parse(raw) : {};
        const entry = all[providerId];
        if (!entry || !Array.isArray(entry.models)) return null;
        if (Date.now() - (entry.ts || 0) > MODELS_TTL_MS) return null;
        return entry.models;
    } catch (_) {
        return null;
    }
}

/** Подписи моделей, которые прислал провайдер (id → название). */
export function getCachedModelLabels(providerId) {
    try {
        const raw = localStorage.getItem(MODELS_CACHE_KEY);
        const all = raw ? JSON.parse(raw) : {};
        const entry = all[providerId];
        if (!entry || Date.now() - (entry.ts || 0) > MODELS_TTL_MS) return {};
        return entry.labels && typeof entry.labels === 'object' ? entry.labels : {};
    } catch (_) {
        return {};
    }
}

/** Окно контекста модели, если провайдер прислал его в списке моделей. */
export function getCachedModelContext(providerId, model) {
    try {
        const raw = localStorage.getItem(MODELS_CACHE_KEY);
        const all = raw ? JSON.parse(raw) : {};
        const entry = all[providerId];
        if (!entry || Date.now() - (entry.ts || 0) > MODELS_TTL_MS) return null;
        const value = entry.contextWindows && entry.contextWindows[model];
        const number = Number(value);
        return Number.isFinite(number) && number > 0 ? number : null;
    } catch (_) {
        return null;
    }
}

export function setCachedModels(providerId, models, labels = {}, contextWindows = {}) {
    try {
        const raw = localStorage.getItem(MODELS_CACHE_KEY);
        const all = raw ? JSON.parse(raw) : {};
        all[providerId] = { ts: Date.now(), models, labels, contextWindows };
        localStorage.setItem(MODELS_CACHE_KEY, JSON.stringify(all));
    } catch (_) { /* ignore */ }
}

export function clearCachedModels(providerId) {
    try {
        const raw = localStorage.getItem(MODELS_CACHE_KEY);
        const all = raw ? JSON.parse(raw) : {};
        if (providerId) delete all[providerId];
        else for (const key of Object.keys(all)) delete all[key];
        localStorage.setItem(MODELS_CACHE_KEY, JSON.stringify(all));
    } catch (_) { /* ignore */ }
}

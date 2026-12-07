/**
 * contextCompaction.js — сжатие истории чата через compact_context(summary).
 *
 * Сводка хранит решения и обещания, но не подменяет сцену: координаты, UUID
 * и id операций модель по-прежнему берёт из get_scene_state / get_object.
 */

export const COMPACT_TOOL_NAME = 'compact_context';
export const COMPACT_NUDGE_PREFIX = '[Служебное напоминание]';

const KEEP_RECENT = 8;
export const COMPACT_AT = 0.8;

export const COMPACT_TOOL = Object.freeze({
    type: 'function',
    function: {
        name: COMPACT_TOOL_NAME,
        description:
            'Сжимает историю диалога, когда контекст разросся. Передай summary — ' +
            'решения, обещания, что сделано и что осталось. Не перечисляй UUID, ' +
            'координаты и id операций: они берутся из get_scene_state/get_object.',
        parameters: {
            type: 'object',
            properties: {
                summary: { type: 'string', description: 'Краткая сводка предыдущей части диалога.' }
            },
            required: ['summary']
        }
    }
});

/** Текст из content сообщения (строка или массив частей). */
export function contentText(content) {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        return content
            .map((part) => {
                if (part?.type === 'text') return part.text || '';
                if (part?.type === 'image_url') return '[изображение]';
                return '';
            })
            .filter(Boolean)
            .join('\n');
    }
    return content == null ? '' : String(content);
}

/** Последняя просьба пользователя — её нельзя потерять при сжатии. */
export function lastUserText(messages) {
    const list = Array.isArray(messages) ? messages : [];
    for (let i = list.length - 1; i >= 0; i -= 1) {
        if (list[i]?.role === 'user' && !isNudge(list[i])) {
            return contentText(list[i].content).slice(0, 2000);
        }
    }
    return '';
}

function isNudge(message) {
    return message?.role === 'user'
        && contentText(message.content).startsWith(COMPACT_NUDGE_PREFIX);
}

/**
 * Заменяет старую часть истории сводкой.
 * Возвращает null, если сжимать нечего.
 */
export function compactMessages(messages, summary, {
    keepRecent = KEEP_RECENT,
    mustKeepFrom = -1
} = {}) {
    const list = Array.isArray(messages) ? messages : [];
    const text = String(summary || '').trim();
    if (list.length < 4 || !text) return null;

    let lastUser = -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
        if (list[i]?.role === 'user' && !isNudge(list[i])) { lastUser = i; break; }
    }

    let cut = Math.max(0, list.length - Math.max(1, keepRecent));
    if (lastUser >= cut) cut = lastUser;
    if (Number.isInteger(mustKeepFrom) && mustKeepFrom >= 0) {
        cut = Math.min(cut, mustKeepFrom);
    }
    cut = adjustCut(list, cut);
    if (cut <= 0 || cut >= list.length) return null;

    const tail = list.slice(cut).filter((message) => !isNudge(message));
    while (tail.length && tail[0]?.role === 'tool') tail.shift();
    if (!tail.length) return null;

    const goal = lastUserText(list);
    const summaryMessage = {
        role: 'user',
        content: [
            '[Сжатие контекста]',
            'Это сводка предыдущей части диалога, а не новое задание.',
            text,
            goal ? `Текущая задача: ${goal}` : '',
            'Факты о сцене здесь не хранятся — бери их из get_scene_state / get_object.',
            'Продолжай с текущего шага; не повторяй уже выполненные вызовы.'
        ].filter(Boolean).join('\n\n')
    };

    return {
        messages: [summaryMessage, ...tail],
        removed: list.length - tail.length,
        kept: tail.length
    };
}

/** Не начинаем хвост с tool-ответа без его assistant.tool_calls. */
function adjustCut(messages, cut) {
    if (cut <= 0 || cut >= messages.length) return cut;
    if (messages[cut]?.role !== 'tool') return cut;

    let i = cut - 1;
    while (i >= 0 && messages[i]?.role === 'tool') i -= 1;
    if (i >= 0 && messages[i]?.role === 'assistant' && messages[i].tool_calls?.length) {
        return i;
    }

    while (cut < messages.length && messages[cut]?.role === 'tool') cut += 1;
    return cut;
}

/** Пора напомнить модели о сжатии: только по окну, которое сообщил провайдер. */
export function shouldNudgeCompact(promptTokens, messageCount, contextWindowTokens) {
    const prompt = Number(promptTokens);
    const window = Number(contextWindowTokens);
    if (!Number.isFinite(prompt) || !Number.isFinite(window) || window <= 0) return false;
    return prompt >= window * COMPACT_AT && Number(messageCount) >= 12;
}

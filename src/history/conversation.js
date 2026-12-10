/** Версия схемы истории. Меняется при несовместимых изменениях. */
export const HISTORY_VERSION = 1;

/** Стабильный id диалога. */
export function createHistoryId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        return globalThis.crypto.randomUUID();
    }
    return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Заголовок из первого сообщения пользователя. */
export function titleFromTranscript(transcript = []) {
    const first = transcript.find((item) => item && item.role === 'user' && item.text);
    const text = String(first ? first.text : '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/[#*_`>|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!text) return 'Новый диалог';
    return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/**
 * Копия сообщений для IndexedDB. Картинки в историю не кладём: они могут быть
 * тяжёлыми, а в первой версии истории вложения не восстанавливаются.
 */
export function cloneMessagesForHistory(messages = []) {
    const copy = JSON.parse(JSON.stringify(Array.isArray(messages) ? messages : []));
    for (const message of copy) {
        if (!message || !Array.isArray(message.content)) continue;
        message.content = message.content.filter((part) => part && part.type !== 'image_url');
        if (message.content.length === 1 && message.content[0].type === 'text') {
            message.content = message.content[0].text;
        } else if (!message.content.length) {
            message.content = '[вложение не сохранено в истории]';
        }
    }
    return copy;
}

export function summarize(conversation) {
    return {
        id: conversation.id,
        namespace: conversation.namespace,
        projectName: conversation.projectName || '',
        projectUid: conversation.projectUid || null,
        title: conversation.title,
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
        messageCount: Array.isArray(conversation.messages) ? conversation.messages.length : 0
    };
}

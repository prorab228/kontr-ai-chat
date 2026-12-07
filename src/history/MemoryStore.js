import { HISTORY_VERSION, summarize } from './conversation.js';

/** Запасное хранилище в памяти: если IndexedDB недоступен. */
export class MemoryStore {
    constructor() {
        this.items = new Map();
    }

    async list(namespace) {
        return [...this.items.values()]
            .filter((item) => item.namespace === namespace)
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
            .map(summarize);
    }

    async load(namespace, id) {
        const item = this.items.get(id);
        return item && item.namespace === namespace ? item : null;
    }

    async save(conversation) {
        const item = {
            ...conversation,
            version: conversation.version || HISTORY_VERSION
        };
        this.items.set(item.id, item);
        return item;
    }

    async delete(namespace, id) {
        const item = this.items.get(id);
        if (item && item.namespace === namespace) this.items.delete(id);
    }

    async clear(namespace) {
        for (const [id, item] of this.items) {
            if (item.namespace === namespace) this.items.delete(id);
        }
    }
}

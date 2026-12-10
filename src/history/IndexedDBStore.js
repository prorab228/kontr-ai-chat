import { HISTORY_VERSION, summarize } from './conversation.js';

const DB_NAME = 'kontr-ai-chat-history';
const DB_VERSION = 1;
const STORE = 'conversations';
const MAX_CONVERSATIONS = 30;

/**
 * Локальная история диалогов в IndexedDB.
 * Одна база на origin; диалоги разделены полем namespace (проект/чат).
 */
export class IndexedDBStore {
    constructor({ dbName = DB_NAME } = {}) {
        this.dbName = dbName;
        this._db = null;
        this._opening = null;
    }

    _open() {
        if (this._db) return Promise.resolve(this._db);
        if (this._opening) return this._opening;
        this._opening = new Promise((resolve, reject) => {
            if (!globalThis.indexedDB) {
                reject(new Error('IndexedDB недоступен'));
                return;
            }
            const request = indexedDB.open(this.dbName, DB_VERSION);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(STORE)) {
                    const store = db.createObjectStore(STORE, { keyPath: 'id' });
                    store.createIndex('namespace', 'namespace', { unique: false });
                    store.createIndex('namespace_updatedAt', ['namespace', 'updatedAt'], { unique: false });
                }
            };
            request.onsuccess = () => {
                this._db = request.result;
                this._db.onversionchange = () => {
                    this._db.close();
                    this._db = null;
                };
                resolve(this._db);
            };
            request.onerror = () => reject(request.error || new Error('Не удалось открыть IndexedDB'));
            request.onblocked = () => reject(new Error('IndexedDB заблокирован другой вкладкой'));
        }).finally(() => {
            this._opening = null;
        });
        return this._opening;
    }

    async _all(db) {
        return new Promise((resolve, reject) => {
            const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
            request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
            request.onerror = () => reject(request.error || new Error('Не удалось прочитать историю'));
        });
    }

    async list(namespace) {
        const db = await this._open();
        const all = await this._all(db);
        return all
            .filter((item) => item && item.namespace === namespace)
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
            .map(summarize);
    }

    async listAll() {
        const db = await this._open();
        const all = await this._all(db);
        return all
            .filter(Boolean)
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
            .map(summarize);
    }

    async load(namespace, id) {
        const db = await this._open();
        const item = await new Promise((resolve, reject) => {
            const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
            request.onsuccess = () => resolve(request.result || null);
            request.onerror = () => reject(request.error || new Error('Не удалось открыть диалог'));
        });
        if (!item || item.namespace !== namespace) return null;
        return item;
    }

    async save(conversation) {
        const db = await this._open();
        const item = {
            ...conversation,
            version: conversation.version || HISTORY_VERSION
        };
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).put(item);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('Не удалось сохранить диалог'));
            tx.onabort = () => reject(tx.error || new Error('Сохранение диалога отменено'));
        });

        // Держим не больше MAX_CONVERSATIONS на namespace.
        const all = await this._all(db);
        const own = all
            .filter((entry) => entry && entry.namespace === conversation.namespace)
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        const extra = own.slice(MAX_CONVERSATIONS);
        if (extra.length) {
            await new Promise((resolve) => {
                const tx = db.transaction(STORE, 'readwrite');
                const store = tx.objectStore(STORE);
                for (const entry of extra) store.delete(entry.id);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
                tx.onabort = () => resolve();
            });
        }
        return item;
    }

    async delete(namespace, id) {
        const db = await this._open();
        const current = await this.load(namespace, id);
        if (!current) return;
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).delete(id);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('Не удалось удалить диалог'));
        });
    }

    async clear(namespace) {
        const db = await this._open();
        const all = await this._all(db);
        const ids = all.filter((item) => item && item.namespace === namespace).map((item) => item.id);
        if (!ids.length) return;
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readwrite');
            const store = tx.objectStore(STORE);
            for (const id of ids) store.delete(id);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('Не удалось очистить историю'));
        });
    }

    async clearAll() {
        const db = await this._open();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error('Не удалось очистить историю'));
        });
    }
}

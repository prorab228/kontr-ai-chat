/**
 * keyStorage.js — единое хранилище ключей для веба и десктопа.
 *
 * Задача — убрать из AiClient ветвления «если десктоп, то IPC, иначе localStorage».
 * Реализаций две:
 *   • IpcKeyStorage   — ключи живут в main-процессе, зашифрованы safeStorage;
 *   • WebKeyStorage   — localStorage браузера (другого варианта в вебе нет).
 *
 * Наружу отдаётся только «есть/нет» и флаг шифрования: сами ключи в рендерер
 * на десктопе не попадают.
 */

const KEY_PREFIX = 'ai_key_';

export class WebKeyStorage {
    constructor(prefix = KEY_PREFIX) {
        this.prefix = prefix;
    }

    /** @returns {{secure: boolean, has: Record<string, boolean>}} */
    async status(providerIds = []) {
        const has = {};
        for (const id of providerIds) has[id] = !!this.get(id);
        return { secure: false, has };
    }

    get(providerId) {
        try {
            return localStorage.getItem(this.prefix + providerId) || '';
        } catch (_) {
            return '';
        }
    }

    async set(providerId, key) {
        localStorage.setItem(this.prefix + providerId, key);
    }

    async remove(providerId) {
        localStorage.removeItem(this.prefix + providerId);
    }
}

export class IpcKeyStorage {
    constructor(api) {
        this.api = api;
    }

    async status() {
        const data = await this.api.keys();
        return {
            secure: !!(data && data.secure),
            has: (data && data.has) || {}
        };
    }

    /** В рендерер ключи не отдаются — только признак «сохранён». */
    get() {
        return '';
    }

    async set(providerId, key) {
        return await this.api.setKey(providerId, key);
    }

    async remove(providerId) {
        await this.api.deleteKey(providerId);
    }
}

/**
 * @param {boolean} isDesktop
 * @returns {WebKeyStorage|IpcKeyStorage}
 */
export function createKeyStorage(isDesktop) {
    if (isDesktop && globalThis.electronAPI && globalThis.electronAPI.ai) {
        return new IpcKeyStorage(globalThis.electronAPI.ai);
    }
    return new WebKeyStorage();
}

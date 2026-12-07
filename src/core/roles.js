/**
 * roles.js — роли чата.
 *
 * Роли передаёт хост: id, label, hint, icon, systemPrompt, groups, readOnly,
 * confirmActions, tools. Если хост ничего не передал, работает нейтральный
 * ассистент без инструментов.
 */

const DEFAULT_ROLE_DEF = {
    id: 'assistant',
    label: 'Ассистент',
    icon: 'fa-comment-dots',
    hint: 'Отвечает на вопросы и помогает с задачей',
    readOnly: false,
    confirmActions: false,
    groups: [],
    tools: null,
    placeholder: 'Сообщение…',
    systemPrompt: 'Ты — полезный ИИ-ассистент. Отвечай по делу. '
        + 'Если доступны инструменты, используй их, когда это помогает выполнить задачу.'
};

export let ROLES = { assistant: DEFAULT_ROLE_DEF };
export let DEFAULT_ROLE = 'assistant';

/**
 * @param {Array|Object} input — массив ролей или объект id → роль.
 * @param {string} [defaultId] — id роли по умолчанию.
 */
export function configureRoles(input, defaultId = '') {
    const list = Array.isArray(input) ? input : Object.values(input || {});
    const map = {};

    for (const role of list) {
        if (!role || !role.id) continue;
        map[role.id] = {
            id: role.id,
            label: role.label || role.id,
            icon: role.icon || 'fa-comment-dots',
            hint: role.hint || '',
            readOnly: !!role.readOnly,
            confirmActions: !!role.confirmActions,
            groups: Array.isArray(role.groups) ? role.groups : [],
            tools: Array.isArray(role.tools) ? role.tools : null,
            placeholder: role.placeholder || 'Сообщение…',
            systemPrompt: role.systemPrompt || role.prompt || ''
        };
    }

    // Хост ролей не передал — работаем нейтральным ассистентом.
    if (!Object.keys(map).length) {
        ROLES = { assistant: { ...DEFAULT_ROLE_DEF } };
        DEFAULT_ROLE = 'assistant';
        return;
    }

    ROLES = map;
    DEFAULT_ROLE = (defaultId && map[defaultId])
        ? defaultId
        : (map.assistant ? 'assistant' : Object.keys(map)[0]);
}

/** Роль по id; неизвестная — роль по умолчанию. */
export function getRole(roleId) {
    return ROLES[roleId] || ROLES[DEFAULT_ROLE]
        || Object.values(ROLES)[0] || DEFAULT_ROLE_DEF;
}

/** Системный промпт роли. */
export function systemPromptFor(roleId) {
    return getRole(roleId).systemPrompt || '';
}

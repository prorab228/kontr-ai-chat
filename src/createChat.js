/**
 * createChat.js — фасад самостоятельного ИИ-чата.
 *
 * Хост передаёт контейнер, роли и MCP-инструменты. Всё остальное — строки,
 * ключи, настройки, провайдеры, сессия — внутри проекта.
 */

import { configureRoles } from './core/roles.js';
import { ChatSession } from './core/Session.js';
import { TooltipManager } from './lib/tooltip/Tooltip.js';

export function createChat(options = {}) {
    const {
        container,
        roles,
        defaultRoleId,
        tools,
        providers,
        auth,
        translate,
        model,
        confirm,
        onImageClick,
        settingsButton
    } = options;

    if (!container) throw new Error('createChat: container is required');

    configureRoles(roles, defaultRoleId);

    const host = {
        container,
        mcpManager: tools || null,
        providers: Array.isArray(providers) ? providers : [],
        accountManager: auth ? { auth } : null,
        translator: translate ? { translateDynamic: translate } : null,
        parametricModel: model || null,
        confirm,
        onImageClick,
        settingsButton
    };

    const session = new ChatSession(host);

    // В КонтрCAD уже есть TooltipManager редактора — второй не создаём.
    const hostHasTooltip = !!document.querySelector('.custom-tooltip');
    const tooltip = options.tooltips === false
        || (options.tooltips !== true && hostHasTooltip)
        ? null
        : new TooltipManager(host.translator);

    return {
        session,
        panel: session.panel,
        settings: session.settingsModal,
        tooltip,
        openSettings: () => session.settingsModal && session.settingsModal.open(session.providerId),
        sendMessage: (text) => session.sendMessage(text),
        setRole: (roleId) => session.setRole(roleId),
        scrollBottom: () => session.panel && session.panel.scrollBottom(),
        get providerId() { return session.providerId; }
    };
}

# Kontr AI Chat

**Русский** | [English](README.en.md)

[![Demo](https://img.shields.io/badge/demo-GitHub%20Pages-2ea44f)](https://prorab228.github.io/kontr-ai-chat/)
[![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![No build](https://img.shields.io/badge/build-none-brightgreen)](#быстрый-старт)
[![Tests](https://github.com/prorab228/kontr-ai-chat/actions/workflows/test.yml/badge.svg)](https://github.com/prorab228/kontr-ai-chat/actions/workflows/test.yml)

Небольшой самостоятельный ИИ-чат на обычных ES-модулях: панель сообщений,
стриминг, рассуждения, автопрокрутка, блоки кода, настройки, ключи и провайдеры.
Роли и инструменты передаёт хост — сам чат ничего не знает о предметной области.

Чат используется в [КонтрCAD](https://www.kontrcad.ru) — российском
онлайн-3D-САПР.

![Скриншот](docs/screenshot.png)

## Демо

Открыть в браузере: **https://prorab228.github.io/kontr-ai-chat/**

Ключи и настройки хранятся локально в браузере; без ключа чат покажет настройки
провайдера.

## Возможности

- потоковый ответ и отдельные рассуждения модели;
- стандартная автопрокрутка: следит за концом, пока пользователь не ушёл вверх;
  кнопка «вниз» возвращает к концу;
- markdown-минимум: **жирный**, `код`, заголовки, таблицы;
- блоки кода с языком, горизонтальной прокруткой и копированием;
- настройки провайдеров, моделей, температуры, таймаутов и ключей;
- вложения: изображения и текстовые файлы;
- роли с системным промптом и набором инструментов;
- инструменты (tool calls) с подтверждением для изменяющих действий;
- провайдеры: публичный каталог + свои, переданные хостом.

## Быстрый старт

С Node.js:

```bash
npm start
```

Откройте `http://localhost:8101`.

Без Node.js (Python 3):

```bash
python server.py
```

Откройте `http://localhost:8000` — сервер также доступен в локальной сети по IP
машины. Подойдёт и любой другой статический сервер.

Ключи и настройки — в модалке «AI-ассистент» (меню модели). Ключи хранятся в
`localStorage` браузера.

## Подключение к проекту

```js
import { createChat } from './src/createChat.js';

const chat = createChat({
    container: document.getElementById('aiContent'),
    roles,      // необязательно
    tools,      // необязательно
    providers   // необязательно
});
```

`createChat` возвращает `{ panel, session, settings, openSettings, sendMessage,
setRole, scrollBottom }`.

### Роли

```js
{
    id: 'assistant',
    label: 'Ассистент',
    hint: 'Помогает с задачей',
    icon: 'fa-comment-dots',     // класс Font Awesome
    systemPrompt: 'Ты — ...',
    groups: [],
    readOnly: false,
    confirmActions: false,
    tools: null,                 // или белый список имён
    placeholder: 'Сообщение…'
}
```

Без ролей работает нейтральный «Ассистент» без инструментов.

### Инструменты

```js
{
    tools: [ { name, title, description, inputSchema, execute(args) } ],
    _getActiveTools: () => [...],
    listTools: (role) => [...],   // необязательно
    setRoleGroups: (groups) => {},
    setGroupMode: (mode) => {},
    isReadOnly: (name) => false
}
```

`execute` возвращает `{ content: [{ type: 'text', text }], isError? }`.

### Свои провайдеры

Провайдеры, которых нет в публичном каталоге, добавляются **первыми**;
провайдер с тем же `id` переопределяет каталожный.

```js
createChat({
    providers: [{
        id: 'my-api',
        label: 'Мой API',
        adapter: 'openai',
        transport: 'both',    // both | proxy | direct
        auth: 'bearer',       // bearer | api-key | none | bearer-jwt
        baseUrl: 'https://example.com/v1/chat/completions'
    }]
});
```

## Структура

```
src/
  createChat.js          фасад
  ui/ChatPanel.js        сообщения, стрим, автопрокрутка, композер
  ui/SettingsModal.js    провайдеры, ключи, модели, параметры
  providers/             AiClient, настройки, ключи, каталог
  core/Session.js        история, цикл инструментов, usage, abort
  core/roles.js          роли по умолчанию
  lib/tooltip/           подсказки и позиционирование (README и MIT внутри)
  ui/chat.css            тема чата
  ui/chat-code.css       стили блоков кода
vendor/font-awesome/     иконки
```

## Безопасность и ограничения

- Ключи хранятся в `localStorage`; это клиентское приложение, без сервера.
  Для продакшена лучше прокси на своей стороне.
- Прямые запросы из браузера могут упираться в CORS — зависит от провайдера.
- Electron/десктопный прокси и защищённое хранилище ключей — задача хоста;
  чат умеет использовать `globalThis.electronAPI.ai`, если он есть.
- `src/ui/chat.css` — полная тема для standalone; её можно сократить.

## КонтрCAD

Чат вырос из ИИ-ассистента редактора [КонтрCAD](https://www.kontrcad.ru).

- Сайт: [www.kontrcad.ru](https://www.kontrcad.ru)
- Руководство: [kontrcad.ru/pages/type/guides](https://www.kontrcad.ru/pages/type/guides)
- Telegram: [@KontrBugTech](https://t.me/KontrBugTech)
- ВКонтакте: [vk.com/kontrbugtech](https://vk.com/kontrbugtech)

## Лицензия

MIT. См. [LICENSE](LICENSE); ссылки на проект и КонтрCAD — в [NOTICE](NOTICE).

Сторонние компоненты: Font Awesome Free — см.
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

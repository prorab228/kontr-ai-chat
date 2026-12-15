# Kontr AI Chat

[Русский](README.md) | **English**

[![Demo](docs/badges/demo.svg)](https://prorab228.github.io/kontr-ai-chat/)
[![MIT](docs/badges/mit.svg)](LICENSE)
[![No build](docs/badges/no-build.svg)](#quick-start)
[![Tests](https://github.com/prorab228/kontr-ai-chat/actions/workflows/test.yml/badge.svg)](https://github.com/prorab228/kontr-ai-chat/actions/workflows/test.yml)

A small standalone AI chat built with plain ES modules: message panel, streaming,
reasoning, autoscroll, code blocks, settings, keys and providers. Roles and tools
are supplied by the host — the chat itself knows nothing about the domain.

It is used in [KontrCAD](https://www.kontrcad.ru), a Russian online 3D CAD.

<img src="docs/chat-preview.gif" alt="Kontr AI Chat demo" width="760">

## Demo

Open in a browser: **https://prorab228.github.io/kontr-ai-chat/**

Keys and settings are stored locally in the browser; without a key the chat shows
the provider settings.

## Features

- streaming responses and separate model reasoning;
- standard chat autoscroll: follows the bottom until the user scrolls up;
  a “scroll to bottom” button returns to it;
- mini markdown: **bold**, `code`, headings, tables;
- fenced code blocks with language, horizontal scroll and copy;
- provider, model, temperature, timeout and key settings;
- attachments: images and text files;
- roles with a system prompt and a tool set;
- tool calls with confirmation for mutating actions and repair of malformed JSON arguments;
- providers: public catalog plus host-provided ones;
- local conversation history in IndexedDB.

## Quick start

With Node.js:

```bash
npm start
```

Open `http://localhost:8101`.

Without Node.js (Python 3):

```bash
python server.py
```

Open `http://localhost:8000` — the server is also reachable over the local
network by the machine IP. Any other static server will do as well.

Keys and settings live in the “AI assistant” modal (model menu). Keys are stored
in browser `localStorage`.

## Conversation history

The standalone app has a history sidebar on the left. Chats are stored in
IndexedDB and can be reopened, deleted or cleared. The title comes from the first
message.

```js
createChat({
    history: { namespace: 'public' } // or false to disable
});
```

- history is local only, with no cross-device sync;
- attachments are not stored in history;
- role, provider and model are not stored per conversation — the current settings
  apply when a chat is opened;
- `namespace` separates histories (for example, per project in a host).

## Embedding

```js
import { createChat } from './src/createChat.js';

const chat = createChat({
    container: document.getElementById('aiContent'),
    roles,      // optional
    tools,      // optional
    providers   // optional
});
```

`createChat` returns `{ panel, session, settings, openSettings, sendMessage,
setRole, scrollBottom }`.

### Roles

```js
{
    id: 'assistant',
    label: 'Assistant',
    hint: 'Helps with the task',
    icon: 'fa-comment-dots',     // Font Awesome class
    systemPrompt: 'You are ...',
    groups: [],
    readOnly: false,
    confirmActions: false,
    tools: null,                 // or a whitelist of tool names
    placeholder: 'Message…'
}
```

Without roles a neutral “Assistant” without tools is used.

### Tools

```js
{
    tools: [ { name, title, description, inputSchema, execute(args) } ],
    _getActiveTools: () => [...],
    listTools: (role) => [...],   // optional
    setRoleGroups: (groups) => {},
    setGroupMode: (mode) => {},
    isReadOnly: (name) => false
}
```

`execute` returns `{ content: [{ type: 'text', text }], isError? }`.

### Custom providers

Providers that are not in the public catalog are added **first**; a provider with
the same `id` overrides the catalog entry.

```js
createChat({
    providers: [{
        id: 'my-api',
        label: 'My API',
        adapter: 'openai',
        transport: 'both',    // both | proxy | direct
        auth: 'bearer',       // bearer | api-key | none | bearer-jwt
        baseUrl: 'https://example.com/v1/chat/completions'
    }]
});
```

## Structure

```
src/
  createChat.js          facade
  ui/ChatPanel.js        messages, streaming, autoscroll, composer
  ui/SettingsModal.js    providers, keys, models, settings
  providers/             AiClient, settings, keys, catalog
  core/Session.js        history, tool loop, usage, abort
  core/roles.js          default roles
  history/               IndexedDB conversation store
  lib/tooltip/           tooltips and positioning (README and MIT inside)
  lib/jsonrepair/        repair of malformed tool-call JSON arguments (ISC)
  ui/chat.css            chat theme
  ui/history.css         history sidebar
  ui/chat-code.css       code block styles
vendor/font-awesome/     icons
```

## Security and limitations

- Keys are stored in `localStorage`; this is a client-side app with no server.
  For production, put a proxy on your side.
- Direct browser requests may hit CORS, depending on the provider.
- The Electron/desktop proxy and secure key storage are the host’s job; the chat
  can use `globalThis.electronAPI.ai` when it exists.
- `src/ui/chat.css` is chat-only: messages, composer, settings modal and base
  controls; the editor theme is not included.

## KontrCAD

The chat grew out of the AI assistant in the [KontrCAD](https://www.kontrcad.ru)
editor.

- Website: [www.kontrcad.ru](https://www.kontrcad.ru)
- Guide: [kontrcad.ru/pages/type/guides](https://www.kontrcad.ru/pages/type/guides)
- Telegram: [@KontrBugTech](https://t.me/KontrBugTech)
- VK: [vk.com/kontrbugtech](https://vk.com/kontrbugtech)

## License

MIT. See [LICENSE](LICENSE); project and KontrCAD links are in [NOTICE](NOTICE).

Third-party components: Font Awesome Free — see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

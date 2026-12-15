# jsonrepair

Восстановление невалидного JSON. Версия **3.13.0**.

Источник: <https://github.com/josdejong/jsonrepair> (npm-пакет `jsonrepair`).
Лицензия: **ISC** — см. [LICENSE](LICENSE).

Используется в `src/providers/AiClient.js`: модели иногда присылают аргументы
tool-call с синтаксической ошибкой (например, теряют закрывающие скобки).
`jsonrepair` пытается восстановить такой JSON до вызова инструмента; если
восстановить не удалось, пользователь получает понятную ошибку вместо пустых
аргументов `{}`.

```js
import { jsonrepair } from './index.js';

const repaired = jsonrepair(text);
```

Вендорена только regular-версия (без streaming API):

- `index.js` — реэкспорт `jsonrepair`;
- `regular/jsonrepair.js` — восстановитель;
- `utils/stringUtils.js`, `utils/JSONRepairError.js` — зависимости.

# TooltipManager

Небольшая библиотека подсказок для элементов с `data-tooltip-*`.
Работает без зависимостей, стили подключает сама.

## Подключение

```js
import { TooltipManager } from './Tooltip.js';

const tooltip = new TooltipManager(translator);
```

`translator` необязателен. Если передан объект с методом
`translateDynamic(text)`, заголовок и описание пройдут через него.

При создании библиотека:

- добавляет `<link>` на `./tooltip.css` (один раз на страницу);
- создаёт в `document.body` элемент `.custom-tooltip`;
- вешает делегированные обработчики на `mouseover` / `mouseout` / `mousemove`.

## Разметка

```html
<button
    data-tooltip-title="К последнему сообщению"
    data-tooltip-description="Прокрутить чат вниз"
    data-tooltip-delay="150">
    ↓
</button>
```

| Атрибут | Назначение |
|---|---|
| `data-tooltip-title` | Заголовок. Обязателен, иначе подсказки нет |
| `data-tooltip-description` | Описание; вставляется как HTML |
| `data-tooltip-image` | URL картинки под заголовком |
| `data-tooltip-width` | `max-width` обычной подсказки, по умолчанию 280 |
| `data-tooltip-delay` | Задержка в мс; по умолчанию 700 |
| `data-tooltip-panel` | Панельный режим: ширина по элементу, позиция над ним |

Обычная подсказка появляется у курсора. Панельная — над элементом-якорем;
если сверху не помещается, показывается снизу.

## Поведение

- Наведение — задержка, затем показ.
- Уход курсора или `pointerdown` — скрытие.
- Touch: long-press показывает подсказку, отпускание/касание — скрывает.
- `floatingPosition.js` — общие функции позиционирования с учётом границ окна.

## Тема

Цвета берутся из CSS-переменных хоста:

`--border-radius`, `--bg-secondary`, `--shadow-md`, `--text-primary`,
`--text-secondary`.

Если переменных нет, задайте их в теме приложения.

## Лицензия

MIT. Полный текст — [LICENSE](LICENSE) в этой папке; та же лицензия, что и у
всего проекта.

/**
 * Позиционирование «плавающих» fixed-элементов (тултипы, оверлеи ввода,
 * поповеры) относительно курсора или DOM-элемента с учётом границ окна.
 *
 * Стили left/top выставляются в px. Позиционирование работает для
 * position: fixed. Для position: absolute координаты нужно конвертировать
 * в систему координат offsetParent.
 */

const DEFAULTS = {
    offsetX: 0,
    offsetY: 0,
    margin: 8,
    preferX: 'right',      // 'right' | 'left'  — с какой стороны от анкора
    preferY: 'bottom',     // 'bottom' | 'top'  — сверху или снизу
    overflowX: 'flip',     // 'flip' | 'clamp' | 'none'
    overflowY: 'flip',     // 'flip' | 'clamp' | 'none'
};

/**
 * Позиционирует уже отрисованный (измеримый) элемент.
 * @returns {{x:number, y:number, width:number, height:number,
 *            placementX:'right'|'left', placementY:'bottom'|'top', flipped:boolean}}
 */
export function positionFloatingElement(el, opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    const anchor = resolveAnchor(o);

    const rect = el.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;

    // ── X ───────────────────────────────────────────────────────────────
    let x = o.preferX === 'left'
        ? anchor.x - w - o.offsetX
        : anchor.x + o.offsetX;
    let placementX = o.preferX;
    let flipped = false;

    if (o.overflowX === 'flip') {
        if (o.preferX === 'right' && x + w > window.innerWidth - o.margin) {
            x = anchor.x - w - o.offsetX;
            placementX = 'left';
            flipped = true;
        } else if (o.preferX === 'left' && x < o.margin) {
            x = anchor.x + o.offsetX;
            placementX = 'right';
            flipped = true;
        }
    }

    // ── Y ───────────────────────────────────────────────────────────────
    let y = o.preferY === 'top'
        ? anchor.y - h - o.offsetY
        : anchor.y + o.offsetY;
    let placementY = o.preferY;

    if (o.overflowY === 'flip') {
        if (o.preferY === 'bottom' && y + h > window.innerHeight - o.margin) {
            y = anchor.y - h - o.offsetY;
            placementY = 'top';
            flipped = true;
        } else if (o.preferY === 'top' && y < o.margin) {
            y = anchor.y + o.offsetY;
            placementY = 'bottom';
            flipped = true;
        }
    }

    // ── Финальный clamp ─────────────────────────────────────────────────
    // Работает и после flip — на случай, если элемент больше половины окна.
    if (o.overflowX !== 'none') {
        const maxX = Math.max(o.margin, window.innerWidth - w - o.margin);
        if (x > maxX) x = maxX;
        if (x < o.margin) x = o.margin;
    }
    if (o.overflowY !== 'none') {
        const maxY = Math.max(o.margin, window.innerHeight - h - o.margin);
        if (y > maxY) y = maxY;
        if (y < o.margin) y = o.margin;
    }

    el.style.left = x + 'px';
    el.style.top  = y + 'px';

    return { x, y, width: w, height: h, placementX, placementY, flipped };
}

/**
 * Показать элемент, отключив transition на один кадр, измерить, с позиционировать
 * и вернуть transition. Предотвращает «мелькание» на неправильной позиции.
 *
 * @param {HTMLElement} el
 * @param {object} opts  — те же, что у positionFloatingElement, плюс:
 * @param {(el:HTMLElement)=>void} [opts.reveal] — как показать элемент
 *        (например, `el => el.classList.add('active')`).
 */
export function revealAndPosition(el, opts = {}) {
    const prevTransition = el.style.transition;
    el.style.transition = 'none';
    if (typeof opts.reveal === 'function') opts.reveal(el);

    // Принудительный reflow, чтобы браузер посчитал размеры
    void el.offsetWidth;

    const result = positionFloatingElement(el, opts);

    el.style.transition = prevTransition;
    return result;
}

/* ────────────────────────────────────────────────────────────────────── */

function resolveAnchor(opts) {
    const a = opts.anchor;
    if (a instanceof Element) {
        const r = a.getBoundingClientRect();
        return { x: r.left, y: r.top, rect: r };
    }
    if (a && a.rect && typeof a.rect.left === 'number') {
        return { x: a.rect.left, y: a.rect.top, rect: a.rect };
    }
    if (typeof opts.x === 'number' && typeof opts.y === 'number') {
        return { x: opts.x, y: opts.y };
    }
    throw new Error('positionFloatingElement: need x/y or anchor');
}
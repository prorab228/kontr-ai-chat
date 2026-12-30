/**
 * TooltipManager — единые подсказки по `data-tooltip-title` /
 * `data-tooltip-description` (описание вставляется как HTML).
 *
 * `data-tooltip-panel` включает панельный режим: ширина по элементу,
 * позиция над ним, непрозрачный фон и строки label/value. Остальные
 * подсказки остаются обычными «у курсора».
 */
import { positionFloatingElement, revealAndPosition } from './floatingPosition.js';

export class TooltipManager {
    constructor(translator, options = {}) {
        this.translator = translator;
        this.tooltipEl = null;
        this.timeout = null;
        this._currentTarget = null;
        this._lastMouseEvent = null;
        this._panelTarget = null;

        this.showDelay        = options.showDelay        ?? 700;
        this.imageLoadTimeout = options.imageLoadTimeout ?? 400;

        // ── Тач-режим ───────────────────────────────────────────────
        this.enableLongPress  = options.enableLongPress  ?? true;  // long-press на телефоне
        this.longPressDelay   = options.longPressDelay   ?? 550;
        this._longPressTimer  = null;
        // ─────────────────────────────────────────────────────────────

        // Есть ли у устройства настоящий ховер
        this._hoverMq = window.matchMedia('(hover: hover) and (pointer: fine)');
        this._supportsHover = this._hoverMq.matches;

        this._ensureStyles();
        this.init();
    }

    /** Стили лежат рядом с библиотекой и подключаются в обоих хостах. */
    _ensureStyles() {
        if (document.getElementById('kontr-tooltip-css')) return;
        const link = document.createElement('link');
        link.id = 'kontr-tooltip-css';
        link.rel = 'stylesheet';
        link.href = new URL('./tooltip.css', import.meta.url).href;
        document.head.appendChild(link);
    }

    init() {
        this.tooltipEl = document.createElement('div');
        this.tooltipEl.className = 'custom-tooltip';
        document.body.appendChild(this.tooltipEl);

        // Мышиные события подключаем только если есть ховер
        if (this._supportsHover) {
            document.addEventListener('mouseover', this.onMouseOver.bind(this));
            document.addEventListener('mouseout',  this.onMouseOut.bind(this));
            document.addEventListener('mousemove', this.onMouseMove.bind(this));
        }

        // Динамическое переключение (например, отключили мышь на гибриде)
        const onChange = (e) => {
            this._supportsHover = e.matches;
            if (!e.matches) this._hideImmediate();
        };
        if (this._hoverMq.addEventListener) this._hoverMq.addEventListener('change', onChange);
        else if (this._hoverMq.addListener)   this._hoverMq.addListener(onChange); // старый Safari

        // Тач: любой тап мгновенно гасит тултип; long-press — опционально показывает
        document.addEventListener('pointerdown', this._onPointerDown.bind(this), true);
        document.addEventListener('pointerup',   this._onPointerUp.bind(this),   true);
        document.addEventListener('pointercancel', () => this._clearLongPress(), true);
    }

    // ── Touch ────────────────────────────────────────────────────────

    _onPointerDown(e) {
        if (e.pointerType !== 'touch') return;

        // Любое касание — немедленно убираем тултип,
        // даже если он был открыт long-press'ом на другой кнопке
        this._hideImmediate();

        if (!this.enableLongPress) return;

        const target = e.target.closest?.('[data-tooltip-title]');
        if (!target) return;

        this._clearLongPress();
        this._longPressTimer = setTimeout(() => {
            this._longPressTimer = null;
            this._showAt(target, e.clientX, e.clientY);
        }, this.longPressDelay);
    }

    _onPointerUp(e) {
        if (e.pointerType !== 'touch') return;
        // Палец ушёл раньше longPressDelay → отменяем показ
        this._clearLongPress();
    }

    _clearLongPress() {
        if (this._longPressTimer) {
            clearTimeout(this._longPressTimer);
            this._longPressTimer = null;
        }
    }

    _hideImmediate() {
        clearTimeout(this.timeout);
        this._clearLongPress();
        if (!this.tooltipEl) return;
        this.tooltipEl.style.display = 'none';
        this.tooltipEl.style.opacity = '0';
        this._currentTarget = null;
        this._lastMouseEvent = null;
        this._panelTarget = null;
    }

    /** Цель ещё на странице, видима и имеет подсказку. */
    _isTargetAlive(target) {
        return Boolean(target?.isConnected
            && target.hasAttribute?.('data-tooltip-title')
            && target.getClientRects?.().length);
    }

    // ── Hover (mouse) ────────────────────────────────────────────────

    onMouseOver(e) {
        if (!this._supportsHover) return;              // ← жёсткий guard
        const target = e.target.closest?.('[data-tooltip-title]') || null;
        if (this._currentTarget && this._currentTarget !== target) this._hideImmediate();
        if (!target || this._currentTarget === target) return;

        this._lastMouseEvent = e;
        this._currentTarget = target;

        const delay = target.dataset.tooltipDelay !== undefined
            ? parseInt(target.dataset.tooltipDelay, 10)
            : this.showDelay;

        clearTimeout(this.timeout);
        this.timeout = setTimeout(() => this._showAt(target), delay);
    }

    onMouseOut(e) {
        if (!this._supportsHover) return;
        const target = e.target.closest('[data-tooltip-title]');
        if (!target) return;
        if (e.relatedTarget && target.contains(e.relatedTarget)) return;
        if (this._currentTarget !== target) return;

        this._hideImmediate();
    }

    onMouseMove(e) {
        this._lastMouseEvent = e;
        if (!this._supportsHover) return;
        const target = this._currentTarget;
        if (target && (!this._isTargetAlive(target) || !target.contains?.(e.target))) {
            this._hideImmediate();
            return;
        }
        if (this._panelTarget) return; // панель привязана к элементу, не к курсору
        if (this.tooltipEl.style.display !== 'block') return;

        positionFloatingElement(this.tooltipEl, {
            x: e.clientX, y: e.clientY,
            offsetX: 20, offsetY: 20, margin: 12,
        });
    }

    // ── Показ ────────────────────────────────────────────────────────

    _showAt(target, x, y) {
        if (!this._isTargetAlive(target)) {
            this._hideImmediate();
            return;
        }
        const cx = x ?? this._lastMouseEvent?.clientX ?? 0;
        const cy = y ?? this._lastMouseEvent?.clientY ?? 0;

        let title = target.dataset.tooltipTitle || '';
        let desc  = target.dataset.tooltipDescription || '';
        const image = target.dataset.tooltipImage || '';
        const width = parseInt(target.dataset.tooltipWidth) || 280;
        const panel = target.hasAttribute('data-tooltip-panel');
        this._panelTarget = panel ? target : null;

        if (this.translator) {
            title = this.translator.translateDynamic(title);
            desc  = this.translator.translateDynamic(desc);
        }

        let html = `<strong>${title}</strong>`;
        if (image) html += `<br><img src="${image}" alt="${title}" style="max-width:100%;border-radius:6px;margin-top:6px;display:block;">`;
        if (desc)  html += `<br><span style="color:var(--text-secondary);font-size:12px;">${desc}</span>`;

        this.tooltipEl.innerHTML = html;
        this.tooltipEl.classList.toggle('custom-tooltip--panel', panel);

        if (panel) {
            const rect = target.getBoundingClientRect();
            const panelWidth = Math.min(
                Math.max(240, Math.round(rect.width)),
                Math.max(240, window.innerWidth - 24)
            );
            this.tooltipEl.style.width = panelWidth + 'px';
            this.tooltipEl.style.maxWidth = 'none';
        } else {
            this.tooltipEl.style.width = '';
            this.tooltipEl.style.maxWidth = width + 'px';
        }

        this._currentTarget = target;
        this._lastMouseEvent = { clientX: cx, clientY: cy };

        this._revealAsync();
    }

    async _revealAsync() {
        if (!this._isTargetAlive(this._currentTarget) || !this._lastMouseEvent) return;

        const imgs = this.tooltipEl.querySelectorAll('img');
        if (imgs.length > 0) {
            await this._waitForImages(imgs);
            if (!this._isTargetAlive(this._currentTarget)) return;
            await new Promise(r => requestAnimationFrame(r));
            if (!this._isTargetAlive(this._currentTarget)) return;
        }

        this._reveal();
    }

    _reveal() {
        if (!this._isTargetAlive(this._currentTarget) || !this._lastMouseEvent) return;

        if (this._panelTarget) {
            revealAndPosition(this.tooltipEl, {
                anchor: this._panelTarget,
                preferX: 'right',
                preferY: 'top',
                offsetX: 0,
                offsetY: 6,
                overflowX: 'clamp',
                overflowY: 'flip',
                reveal: el => {
                    el.style.display = 'block';
                    el.style.opacity = '1';
                },
            });
            return;
        }

        revealAndPosition(this.tooltipEl, {
            x: this._lastMouseEvent.clientX,
            y: this._lastMouseEvent.clientY,
            offsetX: 20, offsetY: 20, margin: 12,
            reveal: el => {
                el.style.display = 'block';
                el.style.opacity = '1';
            },
        });
    }

    _waitForImages(imgs) {
        const waits = Array.from(imgs).map(img => {
            if (img.complete && img.naturalWidth > 0) return Promise.resolve();
            return new Promise(resolve => {
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    img.removeEventListener('load', finish);
                    img.removeEventListener('error', finish);
                    clearTimeout(timer);
                    resolve();
                };
                const timer = setTimeout(finish, this.imageLoadTimeout);
                img.addEventListener('load', finish);
                img.addEventListener('error', finish);
            });
        });
        return Promise.all(waits);
    }
}

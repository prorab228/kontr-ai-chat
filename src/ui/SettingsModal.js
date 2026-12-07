/**
 * AiSettingsModal.js — модалка «ИИ-ассистент».
 *
 * Здесь всё, что не помещается в узкую панель чата: провайдеры и ключи,
 * список моделей (в том числе подтянутый из API), свой OpenAI-совместимый
 * URL, температура и режим стриминга.
 */

import {
    loadAiSettings,
    saveAiSettings,
    resetAiSettings,
    clearCachedModels
} from '../providers/settings.js';

const SETTINGS_TEMPLATE = `
<div id="aiSettingsModal" class="modal-overlay">
    <div class="modal-content modal-lg">
        <div class="modal-header">
            <h3> AI-ассистент</h3>
            <button class="close-modal">&times;</button>
        </div>
        <div class="modal-body">
            <div class="modal-section">
                <label>Провайдер</label>
                <select id="aiSettingsProviderSelect" class="modal-select"></select>
                <p class="property-hint" id="aiSettingsNotes"></p>
            </div>

            <div class="modal-section" id="aiSettingsKeySection">
                <label>Ключ доступа</label>
                <div class="ai-settings-row">
                    <input type="password" id="aiSettingsKeyInput" class="modal-input"
                           autocomplete="off" spellcheck="false">
                    <button id="aiSettingsKeySave" class="btn-primary btn-small">Сохранить</button>
                    <button id="aiSettingsKeyDelete" class="btn-secondary btn-small">Удалить</button>
                </div>
                <p class="property-hint" id="aiSettingsKeyStatus">Ключ не задан</p>
            </div>

            <div class="modal-section" id="aiSettingsUrlSection" style="display: none;">
                <label>URL запроса chat/completions</label>
                <input type="text" id="aiSettingsBaseUrl" class="modal-input"
                       placeholder="http://localhost:1234/v1/chat/completions" spellcheck="false">
                <p class="property-hint">
                    Подойдёт любой OpenAI-совместимый сервер: vLLM, LiteLLM, LM Studio,
                    корпоративный шлюз.
                </p>
            </div>

            <div class="modal-section" id="aiSettingsModelsSection">
                <label>Модели</label>
                <div class="ai-models" id="aiSettingsModels"></div>
                <div class="ai-settings-row">
                    <input type="text" id="aiSettingsNewModel" class="modal-input" placeholder="своя модель">
                    <button id="aiSettingsAddModel" class="btn-secondary btn-small">Добавить</button>
                    <button id="aiSettingsRefreshModels" class="btn-secondary btn-small">Обновить список</button>
                </div>
                <p class="property-hint" id="aiSettingsModelsStatus"></p>
            </div>

            <details class="modal-section">
                <summary class="property-subgroup-title collapsible">
                    <span class="property-subgroup-text">Параметры</span>
                    <i class="fas fa-chevron-down property-subgroup-chevron is-collapsed"></i>
                </summary>

                <div class="property-subgroup">
                    <div class="property-label">Генерация</div>
                    <div class="ai-settings-row">
                        <label class="ai-param">Температура
                            <input type="number" id="aiSettingsTemperature" min="0" max="2" step="0.1">
                        </label>
                        <label class="ai-param">Макс. токенов (0 — без ограничения)
                            <input type="number" id="aiSettingsMaxTokens" min="0" max="32000" step="256"
                                   placeholder="0">
                        </label>
                        <label class="ai-param" id="aiSettingsReasoningRow" style="display:none">Глубина размышлений (GigaChat)
                            <select id="aiSettingsReasoning" class="modal-select">
                                <option value="off">выключено</option>
                                <option value="low">низкая</option>
                                <option value="medium">средняя</option>
                                <option value="high">высокая</option>
                            </select>
                        </label>
                    </div>
                </div>

                <div class="property-subgroup">
                    <div class="property-label">Лимиты и таймауты</div>
                    <div class="ai-settings-row">
                        <label class="ai-param">Таймаут хода, мин (0 — без лимита)
                            <input type="number" id="aiSettingsTurnTimeout" min="0" max="120" step="5"
                                   placeholder="10">
                        </label>
                        <label class="ai-param">Таймаут запроса, с (0 — без лимита)
                            <input type="number" id="aiSettingsRequestTimeout" min="0" max="3600" step="30"
                                   placeholder="180">
                        </label>
                        <label class="ai-param">Запросов в минуту (0 — без лимита)
                            <input type="number" id="aiSettingsRpm" min="0" max="600" step="5"
                                   placeholder="25">
                        </label>
                    </div>
                </div>

                <div class="property-subgroup">
                    <div class="property-label">Поведение</div>
                    <label class="checkbox-row">
                        <input type="checkbox" id="aiSettingsStream">
                        <span>Печатать ответ по мере готовности (стриминг)</span>
                    </label>
                    <label class="checkbox-row">
                        <input type="checkbox" id="aiSettingsUsageBar">
                        <span>Показывать расход токенов под чатом</span>
                    </label>
                    <label class="ai-param">Режим групп инструментов
                        <select id="aiSettingsGroupMode" class="modal-select">
                            <option value="add" selected>Только добавлять — стабильнее кэш</option>
                            <option value="switch">Переключать — меньше контекста</option>
                        </select>
                    </label>
                    <p class="property-hint">
                        «Переключать» заменяет набор групп при смене задачи; «Только добавлять»
                        сохраняет уже открытые группы, но контекст растёт.
                    </p>
                </div>
            </details>
        </div>
        <div class="modal-footer">
            <button id="aiSettingsReset" class="btn-secondary">Сбросить настройки ИИ</button>
            <button id="aiSettingsClose" class="btn-primary">Готово</button>
        </div>
    </div>
</div>`;

export class AiSettingsModal {
    constructor({ client, onChanged, onModelPick, confirm } = {}) {
        this.client = client;
        this.onChanged = onChanged || (() => {});
        this.onModelPick = onModelPick || (() => {});
        this.confirm = confirm || ((text, title) => Promise.resolve(window.confirm(text)));
        this.providerId = '';

        if (!document.getElementById('aiSettingsModal')) {
            const holder = document.createElement('div');
            holder.innerHTML = SETTINGS_TEMPLATE;
            document.body.appendChild(holder.firstElementChild);
        }

        this.modal = document.getElementById('aiSettingsModal');
        if (!this.modal) {
            console.warn('[AI] Модалка настроек ИИ не найдена в DOM');
            return;
        }

        this.select = document.getElementById('aiSettingsProviderSelect');
        this.notes = document.getElementById('aiSettingsNotes');
        this.keySection = document.getElementById('aiSettingsKeySection');
        this.keyInput = document.getElementById('aiSettingsKeyInput');
        this.keySave = document.getElementById('aiSettingsKeySave');
        this.keyDelete = document.getElementById('aiSettingsKeyDelete');
        this.keyStatus = document.getElementById('aiSettingsKeyStatus');
        this.urlSection = document.getElementById('aiSettingsUrlSection');
        this.baseUrlInput = document.getElementById('aiSettingsBaseUrl');
        this.modelsSection = document.getElementById('aiSettingsModelsSection');
        this.modelsBox = document.getElementById('aiSettingsModels');
        this.modelsStatus = document.getElementById('aiSettingsModelsStatus');
        this.newModelInput = document.getElementById('aiSettingsNewModel');
        this.addModelBtn = document.getElementById('aiSettingsAddModel');
        this.refreshModelsBtn = document.getElementById('aiSettingsRefreshModels');
        this.temperatureInput = document.getElementById('aiSettingsTemperature');
        this.maxTokensInput = document.getElementById('aiSettingsMaxTokens');
        this.turnTimeoutInput = document.getElementById('aiSettingsTurnTimeout');
        this.requestTimeoutInput = document.getElementById('aiSettingsRequestTimeout');
        this.rpmInput = document.getElementById('aiSettingsRpm');
        this.reasoningInput = document.getElementById('aiSettingsReasoning');
        this.streamInput = document.getElementById('aiSettingsStream');
        this.usageBarInput = document.getElementById('aiSettingsUsageBar');
        this.groupModeInput = document.getElementById('aiSettingsGroupMode');
        this.resetBtn = document.getElementById('aiSettingsReset');
        this.closeBtn = document.getElementById('aiSettingsClose');

        this._wire();
    }

    get available() {
        return !!this.modal;
    }

    _wire() {
        this.select.addEventListener('change', () => {
            this.providerId = this.select.value;
            this._renderProvider();
            this._refreshIfNeeded();
        });

        this.keySave.addEventListener('click', () => this._saveKey());
        this.keyDelete.addEventListener('click', () => this._deleteKey());
        this.keyInput.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                this._saveKey();
            }
        });

        this.baseUrlInput.addEventListener('change', () => {
            saveAiSettings({ customBaseUrl: this.baseUrlInput.value.trim() });
            this.onChanged();
            this._renderProvider();
        });

        this.addModelBtn.addEventListener('click', () => {
            const model = this.newModelInput.value.trim();
            if (!model) return;
            this.client.addCustomModel(this.providerId, model);
            this.newModelInput.value = '';
            this._renderModels();
            this.onChanged();
        });
        this.newModelInput.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') {
                event.preventDefault();
                this.addModelBtn.click();
            }
        });

        this.refreshModelsBtn.addEventListener('click', () => this._refreshModels());

        for (const input of [this.temperatureInput, this.maxTokensInput, this.turnTimeoutInput, this.requestTimeoutInput, this.rpmInput, this.reasoningInput, this.streamInput, this.usageBarInput, this.groupModeInput]) {
            if (!input) continue;
            input.addEventListener('change', () => this._saveParams());
        }

        this.resetBtn.addEventListener('click', () => this._reset());
        this.closeBtn.addEventListener('click', () => this.close());
        this.modal.querySelectorAll('.close-modal').forEach((button) => {
            button.addEventListener('click', () => this.close());
        });
    }

    open(providerId) {
        if (!this.available) return;
        const requested = providerId || this.providerId || '';
        const provider = this.client.get(requested);
        this.providerId = (provider && this.client.isUsable(provider)) ? requested : '';
        if (!this.providerId) {
            const first = this.client.availableProviders().find((item) => !item.disabled);
            this.providerId = first ? first.id : (this.client.providers[0]?.id || '');
        }
        this._renderProviders();
        this._renderParams();
        this._renderProvider();
        this.modal.classList.add('active');
        this._refreshIfNeeded();
    }

    /** Если списка моделей ещё нет в кэше — подтягиваем его у провайдера. */
    async _refreshIfNeeded() {
        try {
            const changed = await this.client.refreshModelsIfStale([this.providerId]);
            if (changed.length) this._renderModels();
        } catch (_) { /* нет ключа или сети — список останется пустым */ }
    }

    close() {
        if (!this.available) return;
        this.modal.classList.remove('active');
    }

    // ------------------------------------------------------------------
    _renderProviders() {
        const providers = this.client.availableProviders();
        const current = providers.find((provider) => provider.id === this.providerId);
        if (!current || current.disabled) {
            const first = providers.find((provider) => !provider.disabled);
            this.providerId = first ? first.id : (providers[0]?.id || '');
        }

        this.select.innerHTML = providers.map((provider) => {
            const suffix = provider.comingSoon
                ? ' (скоро)'
                : provider.disabled ? ' (только десктоп)' : '';
            return `<option value="${provider.id}"${provider.disabled ? ' disabled' : ''}>${provider.label}${suffix}</option>`;
        }).join('');
        this.select.value = this.providerId;
    }

    _renderParams() {
        const ai = loadAiSettings();
        this.temperatureInput.value = ai.temperature;
        this.maxTokensInput.value = ai.maxTokens;
        if (this.turnTimeoutInput) this.turnTimeoutInput.value = ai.turnTimeoutMin;
        if (this.requestTimeoutInput) this.requestTimeoutInput.value = ai.requestTimeoutSec;
        if (this.rpmInput) this.rpmInput.value = ai.requestsPerMinute;
        if (this.reasoningInput) this.reasoningInput.value = ai.reasoningEffort || 'medium';
        if (this.groupModeInput) this.groupModeInput.value = ai.groupMode || 'add';
        if (this.usageBarInput) this.usageBarInput.checked = ai.showUsageBar !== false;
        this.streamInput.checked = !!ai.stream;
    }

    _renderProvider() {
        const provider = this.client.get(this.providerId);
        if (!provider) return;

        // Глубина размышлений есть только у GigaChat: остальным моделям этот
        // параметр не отправляем, значит и поле им показывать незачем.
        const reasoningRow = document.getElementById('aiSettingsReasoningRow');
        if (reasoningRow) reasoningRow.style.display = provider.id === 'gigachat' ? '' : 'none';

        const comingSoon = provider.comingSoon === true;

        // Ключ
        const usesJwt = provider.auth === 'bearer-jwt';
        const needsKey = provider.auth !== 'none' && !usesJwt && !comingSoon;
        this.keySection.style.display = needsKey ? '' : 'none';
        this.keyInput.value = '';
        this.keyInput.placeholder = provider.keyHint || 'API-ключ';

        const hasKey = this.client.hasKey(this.providerId);
        const secure = this.client.keysInfo().secure;
        this.keyStatus.textContent = usesJwt
            ? 'Доступ по аккаунту КонтрCAD — ключ не нужен'
            : (hasKey
                ? `Ключ сохранён${secure ? ' и зашифрован системой' : ' (в браузере)'}`
                : 'Ключ не задан');
        this.keyStatus.classList.toggle('ai-key-ok', usesJwt || hasKey);
        this.keyDelete.disabled = !hasKey || usesJwt;

        // Свой URL
        const isCustom = provider.id === 'custom';
        this.urlSection.style.display = isCustom ? '' : 'none';
        if (isCustom) {
            this.baseUrlInput.value = loadAiSettings().customBaseUrl || '';
        }

        // Модели: у «скоро» их пока нет
        if (this.modelsSection) this.modelsSection.style.display = comingSoon ? 'none' : '';
        this.refreshModelsBtn.disabled = comingSoon;

        // Подсказки
        const notes = [];
        if (provider.notes) notes.push(provider.notes);
        if (provider.keyUrl) {
            notes.push(`<a href="${provider.keyUrl}" target="_blank" rel="noopener">Где взять ключ</a>`);
        }
        if (provider.transport === 'proxy' && !this.client.isDesktop) {
            notes.push('Доступен только в десктопной версии');
        }
        this.notes.innerHTML = notes.join(' · ');

        if (!comingSoon) this._renderModels();
    }

    _renderModels() {
        const provider = this.client.get(this.providerId);
        if (!provider) return;

        const models = this.client.modelsFor(this.providerId);
        const customSet = new Set(this.client.customModelsFor(this.providerId));
        const current = localStorage.getItem('ai_model') || '';

        if (!models.length) {
            this.modelsBox.innerHTML =
                '<span class="property-hint">Список пуст — введите ключ и нажмите «Обновить список» или добавьте модель вручную</span>';
            return;
        }

        this.modelsBox.innerHTML = models.map((model) => {
            const custom = customSet.has(model);
            const active = model === current ? ' ai-model-chip--active' : '';
            const remove = custom
                ? `<span class="ai-model-chip-x" data-remove="${model}" title="Удалить">×</span>`
                : '';
            const label = this.client.labelFor(this.providerId, model);
            return `<span class="ai-model-chip${active}" data-model="${model}" title="${model}">${label}${remove}</span>`;
        }).join('');

        this.modelsBox.querySelectorAll('[data-model]').forEach((chip) => {
            chip.addEventListener('click', (event) => {
                if (event.target.dataset.remove) return;
                this.onModelPick(this.providerId, chip.dataset.model);
                this._renderModels();
            });
        });
        this.modelsBox.querySelectorAll('[data-remove]').forEach((button) => {
            button.addEventListener('click', (event) => {
                event.stopPropagation();
                this.client.removeCustomModel(this.providerId, button.dataset.remove);
                this._renderModels();
                this.onChanged();
            });
        });
    }

    async _refreshModels() {
        const provider = this.client.get(this.providerId);
        if (!provider) return;

        this.refreshModelsBtn.disabled = true;
        this.modelsStatus.textContent = 'Запрашиваю список…';
        try {
            const result = await this.client.listModels(this.providerId);
            this.modelsStatus.textContent = result.detail || `Моделей: ${(result.models || []).length}`;
            this._renderModels();
            this.onChanged();
        } catch (err) {
            this.modelsStatus.textContent = `Не удалось: ${err.message}`;
        } finally {
            this.refreshModelsBtn.disabled = false;
        }
    }

    async _saveKey() {
        const provider = this.client.get(this.providerId);
        if (!provider) return;

        const value = this.keyInput.value.trim();
        if (!value) {
            this.keyStatus.textContent = 'Введите ключ';
            return;
        }

        try {
            await this.client.setKey(this.providerId, value);
            this.keyInput.value = '';
            this._renderProvider();
            this.onChanged();

            this.keyStatus.textContent = 'Ключ сохранён. Проверяю…';
            const result = await this.client.testKey(this.providerId, '');
            this.keyStatus.textContent = `✅ ${result.detail}`;

            // Ключ рабочий — сразу подтягиваем список моделей.
            try {
                await this.client.listModels(this.providerId);
                this._renderModels();
            } catch (_) { /* провайдер не отдаёт список — не критично */ }
            this.onChanged();
        } catch (err) {
            this.keyStatus.textContent = `Ключ сохранён, но проверка не прошла: ${err.message}`;
        }
    }

    async _deleteKey() {
        try {
            await this.client.deleteKey(this.providerId);
            this._renderProvider();
            this.onChanged();
        } catch (err) {
            this.keyStatus.textContent = `Не удалось удалить: ${err.message}`;
        }
    }

    _saveParams() {
        let temperature = Number(this.temperatureInput.value);
        if (!isFinite(temperature) || temperature < 0) temperature = 0;
        if (temperature > 2) temperature = 2;

        let maxTokens = Math.round(Number(this.maxTokensInput.value) || 0);
        if (maxTokens < 0) maxTokens = 0;
        if (maxTokens > 32000) maxTokens = 32000;

        this.temperatureInput.value = temperature;
        this.maxTokensInput.value = maxTokens;

        // Таймауты: 0 — без ограничения (полезно для медленных локальных моделей).
        let turnTimeoutMin = Math.round(Number(this.turnTimeoutInput?.value) || 0);
        if (turnTimeoutMin < 0) turnTimeoutMin = 0;
        if (turnTimeoutMin > 120) turnTimeoutMin = 120;

        let requestTimeoutSec = Math.round(Number(this.requestTimeoutInput?.value) || 0);
        if (requestTimeoutSec < 0) requestTimeoutSec = 0;
        if (requestTimeoutSec > 3600) requestTimeoutSec = 3600;

        if (this.turnTimeoutInput) this.turnTimeoutInput.value = turnTimeoutMin;
        if (this.requestTimeoutInput) this.requestTimeoutInput.value = requestTimeoutSec;

        // Лимит частоты запросов: провайдеры режут агентские циклы (25/мин и т.п.).
        let requestsPerMinute = Math.round(Number(this.rpmInput?.value) || 0);
        if (requestsPerMinute < 0) requestsPerMinute = 0;
        if (requestsPerMinute > 600) requestsPerMinute = 600;
        if (this.rpmInput) this.rpmInput.value = requestsPerMinute;

        const reasoningEffort = this.reasoningInput ? this.reasoningInput.value : (loadAiSettings().reasoningEffort || 'medium');
        const groupMode = this.groupModeInput?.value === 'switch' ? 'switch' : 'add';
        const showUsageBar = this.usageBarInput ? this.usageBarInput.checked : true;

        saveAiSettings({
            temperature,
            maxTokens,
            stream: this.streamInput.checked,
            turnTimeoutMin,
            requestTimeoutSec,
            requestsPerMinute,
            reasoningEffort,
            groupMode,
            showUsageBar
        });
        this.onChanged();
    }

    async _reset() {
        const confirmed = await this.confirm(
            'Сбросить настройки ИИ: температуру, режим стриминга, свой URL и кэш моделей?<br>' +
            '<small style="opacity:0.7">Ключи доступа останутся на месте.</small>',
            'Настройки ИИ'
        );
        if (!confirmed) return;

        resetAiSettings();
        clearCachedModels();
        this._renderParams();
        this._renderProvider();
        this.modelsStatus.textContent = '';
        this.onChanged();
    }
}

// js/components/apiDetailDialog.js - API detail/edit dialog
//
// Renders the full "Add API" / "Edit API" form: name + color + icon,
// preset chips, protocol, base URL, API key (password-ish), temperature
// slider, streaming + thinking toggles, model picker with refresh, and
// Test / Delete / Save buttons.
//
// Design choices:
//   - The same dialog body is shared between "create" and "edit"; the
//     consumer picks the title / confirm label / initial values / what
//     to do on submit. This mirrors the tag-dialog and folder-dialog
//     pattern used elsewhere so a single component owns the layout.
//   - "Test" sends a minimal non-streaming ping through the same request
//     builders the AI features use (buildEndpoint / buildChatRequest) and
//     shows a short excerpt of the model's reply.
//     The "fetch models" button next to the Model input performs a real
//     GET /models request.
//   - "Delete" only renders when editing an existing API. Create flow
//     just shows the "Test" affordance.

import { addAPI, updateAPI, deleteAPI, API_PROTOCOLS, API_ICON_TAGS, getContextLimits } from '../services/db.js';
import { matchContextLimit, formatTokensLong } from '../services/contextLimits.js';
import {
  buildEndpoint,
  buildChatRequest,
  extractResponseText,
  classifyNetworkError,
  networkErrorMessage,
  TEST_TIMEOUT_MS,
} from '../services/api.js';
import { escapeHtml } from './layout.js';
import { confirmDialog } from './dialog.js';

let _dialogCounter = 0;

/**
 * Preset table — selecting a chip auto-fills protocol + baseUrl.
 * "Custom" presets leave the base URL blank so the user can type their
 * own endpoint.
 */
const PRESETS = [
  { id: 'openai',          label: 'OpenAI',       protocol: 'openai',    baseUrl: 'https://api.openai.com/v1',                            modelsPath: '/models' },
  { id: 'claude',          label: 'Claude',       protocol: 'anthropic', baseUrl: 'https://api.anthropic.com',                             modelsPath: '/v1/models' },
  { id: 'gemini',          label: 'Gemini',       protocol: 'gemini',    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',      modelsPath: '/models' },
  { id: 'deepseek',        label: 'DeepSeek',     protocol: 'openai',    baseUrl: 'https://api.deepseek.com/v1',                          modelsPath: '/models' },
  { id: 'openrouter',      label: 'OpenRouter',   protocol: 'openai',    baseUrl: 'https://openrouter.ai/api/v1',                         modelsPath: '/models' },
  { id: 'grok',            label: 'Grok',         protocol: 'openai',    baseUrl: 'https://api.x.ai/v1',                                  modelsPath: '/models' },
  { id: 'custom-openai',   label: 'Custom (OpenAI)',    protocol: 'openai',    baseUrl: '', modelsPath: '/models' },
  { id: 'custom-anthropic',label: 'Custom (Anthropic)', protocol: 'anthropic', baseUrl: '', modelsPath: '/v1/models' },
  { id: 'custom-gemini',   label: 'Custom (Gemini)',    protocol: 'gemini',    baseUrl: '', modelsPath: '/models' },
];

/**
 * Open the API detail dialog.
 * @param {object} [opts]
 * @param {object} [opts.api]     Existing API to edit. Omit to create new.
 * @returns {Promise<object|null>}  Returns the saved API on confirm,
 *   null if the user cancels or deletes the API.
 */
export function openApiDetailDialog(opts = {}) {
  const editing = !!(opts && opts.api);
  const initial = (opts && opts.api) || {};
  _dialogCounter += 1;
  const id = `api-detail-dialog-${_dialogCounter}`;

  return new Promise((resolve) => {
    closeExistingApiDetailDialog();

    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';
    overlay.id = id;
    overlay.innerHTML = `
      <div class="dialog dialog-api-detail" role="dialog" aria-modal="true" aria-labelledby="${id}-title">
        <h3 class="dialog-title" id="${id}-title">${editing ? 'Edit API' : 'New API'}</h3>
        <div class="api-detail-scroll" id="${id}-scroll">

          <div class="api-detail-field">
            <label class="dialog-label" for="${id}-name">Name</label>
            <div class="api-detail-name-row">
              <input type="text" class="dialog-input" id="${id}-name"
                     placeholder="e.g. My OpenAI"
                     maxlength="60"
                     value="${escapeHtml(initial.name || '')}" />
              <div class="api-icon-popover-root">
                <button type="button" class="api-icon-swatch"
                        id="${id}-icon-swatch"
                        aria-label="Choose icon and color">${escapeHtml(initial.icon || 'A')}</button>
              </div>
            </div>
          </div>

          <div class="api-detail-field api-detail-field--anchored">
            <label class="dialog-label" for="${id}-model">Model</label>
            <div class="api-model-row">
              <input type="text" class="dialog-input" id="${id}-model"
                     placeholder="e.g. gpt-4o-mini"
                     value="${escapeHtml(initial.model || '')}" />
              <button type="button" class="api-icon-btn" id="${id}-model-refresh"
                      aria-label="Fetch available models" title="Fetch available models">&#8635;</button>
            </div>
            <div id="${id}-model-dropdown-host"></div>
          </div>

          <div class="api-detail-field">
            <label class="dialog-label" for="${id}-ctx">Context limit</label>
            <div class="api-detail-ctx-row">
              <input type="number" class="dialog-input" id="${id}-ctx"
                     placeholder="e.g. 1000000"
                     min="1" step="1000" inputmode="numeric"
                     value="${initial.contextLimit ? escapeHtml(String(initial.contextLimit)) : ''}" />
              <span class="api-detail-ctx-unit">tokens</span>
            </div>
            <div class="api-detail-field-hint" id="${id}-ctx-hint">Pick a model to look up its context window.</div>
            <button type="button" class="api-detail-ctx-reset" id="${id}-ctx-reset" hidden>Reset to suggestion</button>
          </div>

          <div class="api-detail-collapse-toggle">
            <button type="button" class="api-detail-collapse-btn" id="${id}-collapse-btn" aria-expanded="false" aria-controls="${id}-advanced">
              <span>Detailed settings</span>
              <span class="api-detail-collapse-arrow" aria-hidden="true">▼</span>
            </button>
          </div>

          <div class="api-detail-collapsible" id="${id}-advanced">

            <div class="api-detail-field">
              <label class="dialog-label">Preset</label>
              <div class="api-preset-chips" id="${id}-presets" role="group" aria-label="Provider presets">
                ${PRESETS.map((p) => `
                  <button type="button" class="api-preset-chip" data-preset="${p.id}">${p.label}</button>
                `).join('')}
              </div>
            </div>

            <div class="api-detail-field">
              <label class="dialog-label" for="${id}-protocol">Protocol</label>
              <select class="dialog-input" id="${id}-protocol">
                <option value="openai">OpenAI Compatible</option>
                <option value="anthropic">Anthropic</option>
                <option value="gemini">Gemini</option>
              </select>
            </div>

            <div class="api-detail-field">
              <label class="dialog-label" for="${id}-baseurl">Base URL</label>
              <input type="text" class="dialog-input" id="${id}-baseurl"
                     placeholder="https://api.openai.com/v1"
                     value="${escapeHtml(initial.baseUrl || '')}" />
            </div>

            <div class="api-detail-field">
              <label class="dialog-label" for="${id}-key">API Key</label>
              <div class="api-key-input-wrap">
                <input type="password" class="dialog-input" id="${id}-key"
                       placeholder="sk-..."
                       value="${escapeHtml(initial.apiKey || '')}"
                       autocomplete="off" />
                <button type="button" class="api-key-toggle" data-action="toggle-key-visibility"
                        aria-label="Show / hide key" title="Show / hide">&#128065;</button>
              </div>
            </div>

            <div class="api-detail-field">
              <label class="dialog-label" for="${id}-temp">Temperature <span class="api-slider-value" id="${id}-temp-value">${formatTemp(initial.temperature == null ? 1.0 : initial.temperature)}</span></label>
              <input type="range" class="api-slider" id="${id}-temp" min="0" max="2" step="0.1"
                     value="${initial.temperature == null ? 1.0 : initial.temperature}" />
            </div>

            <div class="api-toggle-row">
              <label class="api-toggle-label" for="${id}-stream">
                <span class="api-toggle-label-text">
                  <span>Streaming</span>
                  <span class="api-toggle-label-hint">Receive responses as they're generated.</span>
                </span>
                <input type="checkbox" class="api-toggle" id="${id}-stream" ${initial.stream ? 'checked' : ''} />
                <span class="api-toggle-track" aria-hidden="true"></span>
              </label>
            </div>

            <div class="api-toggle-row">
              <label class="api-toggle-label" for="${id}-thinking">
                <span class="api-toggle-label-text">
                  <span>Thinking</span>
                  <span class="api-toggle-label-hint">Provider-native reasoning trace (Anthropic / Gemini only; ignored on OpenAI-compatible APIs).</span>
                </span>
                <input type="checkbox" class="api-toggle" id="${id}-thinking" ${initial.thinking ? 'checked' : ''} />
                <span class="api-toggle-track" aria-hidden="true"></span>
              </label>
            </div>

          </div>

        </div>

        <div class="api-detail-actions">
          <div class="api-detail-actions-left">
            <button type="button" class="btn btn-ghost btn-extra-small" id="${id}-test-btn">Test</button>
            <span class="api-detail-test-status" id="${id}-test-status"></span>
          </div>
          <div class="api-detail-actions-right">
            ${editing ? `<button type="button" class="btn btn-danger btn-extra-small" id="${id}-delete-btn">Delete</button>` : ''}
            <button type="button" class="btn btn-ghost btn-extra-small" data-action="cancel">Cancel</button>
            <button type="button" class="btn btn-primary btn-extra-small" id="${id}-save-btn">${editing ? 'Save' : 'Create'}</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    // Local state (not pushed into the DOM so toggles / popovers can read
    // the live values at submit time).
    let state = {
      name: initial.name || '',
      color: initial.color || '#E8C5C5',
      icon: API_ICON_TAGS.includes(initial.icon) ? initial.icon : 'A',
      protocol: API_PROTOCOLS.includes(initial.protocol) ? initial.protocol : 'openai',
      baseUrl: initial.baseUrl || '',
      apiKey: initial.apiKey || '',
      temperature: typeof initial.temperature === 'number' ? initial.temperature : 1.0,
      stream: !!initial.stream,
      thinking: !!initial.thinking,
      model: initial.model || '',
      contextLimit: Number.isFinite(Number(initial.contextLimit)) && Number(initial.contextLimit) > 0
        ? Math.round(Number(initial.contextLimit))
        : null,
      contextLimitSource: initial.contextLimitSource === 'manual' ? 'manual' : 'auto',
      activePreset: detectActivePreset(initial),
    };

    // The context-window catalogue, loaded once when the dialog opens.
    let contextGroups = [];
    // The best match for the currently selected model, if any.
    let contextMatch = null;

    let iconPopoverOpen = false;
    let colorPopoverOpen = false;
    let modelDropdownOpen = false;

    function close(reason, payload = null) {
      // Close any sub-popovers first.
      closeIconPopover();
      closeColorPopover();
      closeModelDropdown();
      document.removeEventListener('keydown', onKey);
      const existing = document.getElementById(id);
      if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      resolve(payload);
      void reason;
    }

    function onKey(ev) {
      if (ev.key === 'Escape') {
        // Let inner popovers consume Escape first.
        if (iconPopoverOpen) { closeIconPopover(); ev.stopPropagation(); return; }
        if (colorPopoverOpen) { closeColorPopover(); ev.stopPropagation(); return; }
        if (modelDropdownOpen) { closeModelDropdown(); ev.stopPropagation(); return; }
        ev.stopPropagation();
        close(null, null);
      }
    }
    document.addEventListener('keydown', onKey);

    /* ----- Input bindings (keep local state in sync) ----- */
    const nameInput = overlay.querySelector(`#${id}-name`);
    const protocolSelect = overlay.querySelector(`#${id}-protocol`);
    const baseUrlInput = overlay.querySelector(`#${id}-baseurl`);
    const keyInput = overlay.querySelector(`#${id}-key`);
    const tempInput = overlay.querySelector(`#${id}-temp`);
    const tempValue = overlay.querySelector(`#${id}-temp-value`);
    const streamInput = overlay.querySelector(`#${id}-stream`);
    const thinkingInput = overlay.querySelector(`#${id}-thinking`);
    const modelInput = overlay.querySelector(`#${id}-model`);
    const refreshBtn = overlay.querySelector(`#${id}-model-refresh`);
    const iconSwatch = overlay.querySelector(`#${id}-icon-swatch`);
    // Paint immediately: the CSS variable drives the swatch background,
    // so without this the button would show the neutral fallback.
    iconSwatch.style.setProperty('--api-icon-color', state.color);
    const testBtn = overlay.querySelector(`#${id}-test-btn`);
    const testStatus = overlay.querySelector(`#${id}-test-status`);
    const saveBtn = overlay.querySelector(`#${id}-save-btn`);
    const deleteBtn = overlay.querySelector(`#${id}-delete-btn`);
    const collapseBtn = overlay.querySelector(`#${id}-collapse-btn`);
    const advancedSection = overlay.querySelector(`#${id}-advanced`);
    const ctxInput = overlay.querySelector(`#${id}-ctx`);
    const ctxHint = overlay.querySelector(`#${id}-ctx-hint`);
    const ctxReset = overlay.querySelector(`#${id}-ctx-reset`);

    /* ----- Context limit (model context window reference) ----- */
    // The catalogue is a reference only — provider limits change over
    // time, so every number we show carries an "estimate" caveat.
    getContextLimits().then((list) => {
      contextGroups = Array.isArray(list) ? list : [];
      applyContextSuggestion();
    }).catch((err) => {
      console.error('[apiDetailDialog] context limits load failed:', err);
      contextGroups = [];
    });

    /**
     * Re-evaluate the suggestion for the current model and update the
     * hint text + the "reset" affordance.
     */
    function applyContextSuggestion() {
      const model = (state.model || '').trim();
      contextMatch = model ? matchContextLimit(model, contextGroups) : null;

      if (!model) {
        ctxHint.textContent = 'Pick a model to look up its context window.';
        ctxHint.className = 'api-detail-field-hint';
        ctxReset.hidden = true;
        return;
      }

      if (!contextMatch) {
        ctxHint.textContent = state.contextLimit
          ? `No entry in the list for "${model}" — keeping ${formatTokensLong(state.contextLimit)}.`
          : `No match in the list for "${model}" — enter a value if you know it.`;
        ctxHint.className = 'api-detail-field-hint';
        ctxReset.hidden = true;
        return;
      }

      // A manual value wins: never silently overwrite what the user typed.
      if (state.contextLimitSource === 'manual' && state.contextLimit) {
        ctxHint.textContent = `Matched "${contextMatch.matchedName}" (${formatTokensLong(contextMatch.limit)}) — keeping your manual value.`;
        ctxHint.className = 'api-detail-field-hint';
        ctxReset.hidden = false;
        return;
      }

      state.contextLimit = contextMatch.limit;
      state.contextLimitSource = 'auto';
      ctxInput.value = String(contextMatch.limit);
      ctxHint.textContent = `Matched "${contextMatch.matchedName}" — ${formatTokensLong(contextMatch.limit)}. Estimate only, provider limits may change.`;
      ctxHint.className = 'api-detail-field-hint is-match';
      ctxReset.hidden = true;
    }

    ctxInput.addEventListener('input', (e) => {
      const value = Math.round(Number(e.target.value));
      if (Number.isFinite(value) && value > 0) {
        state.contextLimit = value;
        state.contextLimitSource = 'manual';
        ctxHint.textContent = `Manual value — ${formatTokensLong(value)}.`;
        ctxHint.className = 'api-detail-field-hint';
        ctxReset.hidden = !contextMatch;
      } else {
        state.contextLimit = null;
        ctxReset.hidden = !contextMatch;
      }
    });

    ctxReset.addEventListener('click', () => {
      state.contextLimitSource = 'auto';
      applyContextSuggestion();
    });

    /* ----- Collapse toggle ----- */
    let isAdvancedExpanded = false;

    collapseBtn.addEventListener('click', () => {
      isAdvancedExpanded = !isAdvancedExpanded;
      collapseBtn.setAttribute('aria-expanded', isAdvancedExpanded);
      advancedSection.classList.toggle('is-expanded', isAdvancedExpanded);
      const arrow = collapseBtn.querySelector('.api-detail-collapse-arrow');
      if (arrow) {
        arrow.style.transform = isAdvancedExpanded ? 'rotate(180deg)' : 'rotate(0deg)';
      }
    });

    nameInput.addEventListener('input', (e) => { state.name = e.target.value; });
    protocolSelect.addEventListener('change', (e) => {
      state.protocol = e.target.value;
      state.activePreset = null;
      updatePresetSelection();
    });
    baseUrlInput.addEventListener('input', (e) => {
      state.baseUrl = e.target.value;
      state.activePreset = null;
      updatePresetSelection();
    });
    keyInput.addEventListener('input', (e) => { state.apiKey = e.target.value; });
    tempInput.addEventListener('input', (e) => {
      state.temperature = Number(e.target.value);
      tempValue.textContent = formatTemp(state.temperature);
    });
    streamInput.addEventListener('change', (e) => { state.stream = !!e.target.checked; });
    thinkingInput.addEventListener('change', (e) => { state.thinking = !!e.target.checked; });
    modelInput.addEventListener('input', (e) => {
      state.model = e.target.value;
      closeModelDropdown();
      applyContextSuggestion();
    });
    modelInput.addEventListener('focus', () => {
      // Show whatever model list we have cached, even before refresh.
      renderModelDropdown();
    });

    /* ----- Icon / color popovers ----- */
    iconSwatch.addEventListener('click', (e) => {
      e.stopPropagation();
      if (iconPopoverOpen) { closeIconPopover(); return; }
      closeColorPopover();
      openIconPopover();
    });

    function openIconPopover() {
      const host = overlay.querySelector('.api-icon-popover-root');
      const pop = document.createElement('div');
      pop.className = 'api-icon-popover';
      pop.dataset.role = 'api-icon-popover';
      pop.innerHTML = API_ICON_TAGS.map((tag) => `
        <button type="button" class="api-icon-popover-swatch"
                data-icon-tag="${tag}"
                style="--api-icon-color:${state.color};"
                aria-label="Icon ${tag}"
                title="${tag}">${tag}</button>
      `).join('') + `
        <div class="api-color-popover api-color-popover--inline" data-role="api-color-popover">
          <div class="api-color-popover-label">Color</div>
          <div class="color-picker" id="${id}-colors">
            ${renderColorPickerSwatches(state.color)}
          </div>
        </div>
      `;
      host.appendChild(pop);
      iconPopoverOpen = true;

      pop.addEventListener('click', (ev) => {
        const tagBtn = ev.target.closest('[data-icon-tag]');
        if (tagBtn) {
          state.icon = tagBtn.dataset.iconTag;
          iconSwatch.textContent = state.icon;
          iconSwatch.style.setProperty('--api-icon-color', state.color);
          // Refresh the popover's swatches to use the new tag.
          pop.querySelectorAll('[data-icon-tag]').forEach((b) => {
            b.classList.toggle('is-active', b.dataset.iconTag === state.icon);
          });
          ev.stopPropagation();
          return;
        }
        const pickColor = ev.target.closest('[data-action="pick-color"]');
        if (pickColor) {
          state.color = pickColor.dataset.color;
          pop.querySelectorAll('[data-icon-tag]').forEach((b) => {
            b.style.setProperty('--api-icon-color', state.color);
          });
          updateSwatchActiveStates();
          ev.stopPropagation();
          return;
        }
        const customColor = ev.target.closest('[data-action="pick-custom-color"]');
        if (customColor) {
          state.color = customColor.value;
          pop.querySelectorAll('[data-icon-tag]').forEach((b) => {
            b.style.setProperty('--api-icon-color', state.color);
          });
          // Reflect on the outer swatch.
          iconSwatch.style.setProperty('--api-icon-color', state.color);
          updateSwatchActiveStates();
          ev.stopPropagation();
          return;
        }
      });

      // Outside-click closes the popover.
      const onDocClick = (ev) => {
        if (!pop.contains(ev.target) && ev.target !== iconSwatch) {
          closeIconPopover();
        }
      };
      pop._cleanup = () => document.removeEventListener('click', onDocClick);
      setTimeout(() => document.addEventListener('click', onDocClick), 0);
    }

    function closeIconPopover() {
      const pop = overlay.querySelector('[data-role="api-icon-popover"]');
      if (pop) {
        if (typeof pop._cleanup === 'function') pop._cleanup();
        pop.remove();
      }
      iconPopoverOpen = false;
    }

    function closeColorPopover() {
      const pop = overlay.querySelector('[data-role="api-color-popover"]');
      if (pop) pop.remove();
      colorPopoverOpen = false;
    }

    function updateSwatchActiveStates() {
      const pop = overlay.querySelector('[data-role="api-icon-popover"]');
      if (!pop) return;
      pop.querySelectorAll('[data-action="pick-color"]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.color && b.dataset.color.toLowerCase() === state.color.toLowerCase());
      });
      const customInput = pop.querySelector('[data-action="pick-custom-color"]');
      if (customInput) customInput.value = state.color;
      iconSwatch.style.setProperty('--api-icon-color', state.color);
      iconSwatch.textContent = state.icon;
    }

    function renderColorPickerSwatches(current) {
      const PRESET_COLORS = [
        '#E8C5C5', '#BFD0DD', '#BFD4C5', '#CFC0D8', '#B8C5D6', '#E8C9B5',
        '#E5DAB8', '#CFC8C0', '#D6C0B8', '#B8D0CC', '#D4BEC5', '#C2D4B8',
      ];
      return PRESET_COLORS.map((c) => `
        <button type="button"
                class="color-swatch ${c.toLowerCase() === (current || '').toLowerCase() ? 'is-active' : ''}"
                style="--color-swatch-bg:${c};"
                data-action="pick-color"
                data-color="${c}"
                aria-label="Pick color ${c}"></button>
      `).join('') + `
        <label class="color-swatch color-swatch-custom" title="Custom color">
          <input type="color" class="color-swatch-input"
                 value="${escapeHtml(current || '#E8C5C5')}"
                 data-action="pick-custom-color" />
          <span aria-hidden="true">+</span>
        </label>
      `;
    }

    /* ----- Initial swatch color paint ----- */
    iconSwatch.style.setProperty('--api-icon-color', state.color);

    /* ----- Preset chip handler ----- */
    function updatePresetSelection() {
      overlay.querySelectorAll('[data-preset]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.preset === state.activePreset);
      });
    }
    overlay.querySelectorAll('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        const presetId = btn.dataset.preset;
        const preset = PRESETS.find((p) => p.id === presetId);
        if (!preset) return;
        state.protocol = preset.protocol;
        state.baseUrl = preset.baseUrl;
        state.activePreset = preset.id;
        protocolSelect.value = state.protocol;
        baseUrlInput.value = state.baseUrl;
        updatePresetSelection();
      });
    });
    updatePresetSelection();

    /* ----- Key visibility ----- */
    overlay.addEventListener('click', (e) => {
      if (e.target.closest('[data-action="toggle-key-visibility"]')) {
        const isPassword = keyInput.type === 'password';
        keyInput.type = isPassword ? 'text' : 'password';
      }
    });

    /* ----- Test button (real connectivity probe) ----- */
    testBtn.addEventListener('click', async () => {
      const missing = !state.baseUrl || !state.apiKey || !String(state.model || '').trim();
      if (missing) {
        testStatus.textContent = 'Set base URL, API key and model first.';
        testStatus.className = 'api-detail-test-status is-error';
        return;
      }
      testStatus.textContent = 'Sending...';
      testStatus.className = 'api-detail-test-status';
      testBtn.disabled = true;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
      try {
        // Non-streaming probe through the same builders the AI features
        // use, so a passing Test means Generate will reach the model too.
        const api = {
          name: state.name,
          protocol: state.protocol,
          baseUrl: state.baseUrl,
          apiKey: state.apiKey,
          model: String(state.model || '').trim(),
          temperature: state.temperature,
        };
        const req = buildChatRequest(api, { system: '', user: 'ping' }, { stream: false });
        const res = await fetch(buildEndpoint(api), {
          method: req.method,
          headers: req.headers,
          body: JSON.stringify(req.body),
          signal: controller.signal,
        });
        if (!res.ok) {
          let detail = '';
          try {
            detail = await res.text();
          } catch (_) {
            detail = '';
          }
          const status = res.status;
          if (status === 401 || status === 403) {
            throw Object.assign(
              new Error(networkErrorMessage({ reason: 'auth', label: state.name, status })),
              { reason: 'auth' }
            );
          }
          throw Object.assign(
            new Error(networkErrorMessage({ reason: 'http', label: state.name, status, detail })),
            { reason: 'http' }
          );
        }
        const json = await res.json();
        const reply = extractResponseText(api, json).trim().replace(/\s+/g, ' ');
        testStatus.textContent = reply
          ? `Connection OK: "${reply.slice(0, 80)}${reply.length > 80 ? '…' : ''}"`
          : 'Connection OK: empty reply.';
        testStatus.className = 'api-detail-test-status is-success';
      } catch (err) {
        const classified = classifyNetworkError(err);
        const reason = (err && err.reason) || classified.reason;
        testStatus.textContent = reason === 'auth' || reason === 'http'
          ? (err && err.message ? err.message : 'Request failed.')
          : networkErrorMessage({ reason, label: state.name });
        testStatus.className = 'api-detail-test-status is-error';
      } finally {
        clearTimeout(timer);
        testBtn.disabled = false;
      }
    });

    /* ----- Save ----- */
    saveBtn.addEventListener('click', async () => {
      const cleanName = (state.name || '').trim();
      if (!cleanName) {
        nameInput.focus();
        nameInput.classList.add('input-error');
        setTimeout(() => nameInput.classList.remove('input-error'), 900);
        return;
      }
      const payload = {
        name: cleanName,
        color: state.color,
        icon: state.icon,
        protocol: state.protocol,
        baseUrl: state.baseUrl.trim(),
        apiKey: state.apiKey,
        temperature: state.temperature,
        stream: state.stream,
        thinking: state.thinking,
        model: state.model.trim(),
        contextLimit: state.contextLimit,
        contextLimitSource: state.contextLimitSource,
      };
      try {
        const saved = editing
          ? await updateAPI(initial.id, payload)
          : await addAPI(payload);
        close('save', saved);
      } catch (err) {
        console.error('[apiDetailDialog] save failed:', err);
        testStatus.textContent = 'Save failed — try again.';
        testStatus.className = 'api-detail-test-status is-error';
      }
    });

    /* ----- Delete ----- */
    if (deleteBtn) {
      deleteBtn.addEventListener('click', async () => {
        if (!editing) return;
        const ok = await confirmDialog(
          `Delete "${(initial.name || 'this API').toString()}"? It will also be removed from any slot.`,
          { title: 'Delete API?', confirmText: 'Delete', confirmVariant: 'danger' }
        );
        if (!ok) return;
        try {
          await deleteAPI(initial.id);
          close('delete', null);
        } catch (err) {
          console.error('[apiDetailDialog] delete failed:', err);
          testStatus.textContent = 'Delete failed — try again.';
          testStatus.className = 'api-detail-test-status is-error';
        }
      });
    }

    /* ----- Cancel (backdrop / button) ----- */
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) { close(null, null); return; }
      if (e.target.closest('[data-action="cancel"]')) { close(null, null); return; }
    });

    /* ----- Model refresh button ----- */
    refreshBtn.addEventListener('click', async () => {
      if (!state.baseUrl || !state.apiKey) {
        testStatus.textContent = 'Set base URL + API key before fetching models.';
        testStatus.className = 'api-detail-test-status is-error';
        return;
      }
      refreshBtn.classList.add('is-loading');
      refreshBtn.disabled = true;
      testStatus.textContent = 'Fetching models...';
      testStatus.className = 'api-detail-test-status';
      try {
        const models = await fetchModels(state);
        state._modelCache = models;
        renderModelDropdown(models);
        testStatus.textContent = models.length > 0
          ? `Found ${models.length} model${models.length === 1 ? '' : 's'}.`
          : 'No models returned.';
        testStatus.className = models.length > 0
          ? 'api-detail-test-status is-success'
          : 'api-detail-test-status is-error';
      } catch (err) {
        console.error('[apiDetailDialog] fetch models failed:', err);
        testStatus.textContent = `Failed: ${err && err.message ? err.message : 'unknown error'}`;
        testStatus.className = 'api-detail-test-status is-error';
      } finally {
        refreshBtn.classList.remove('is-loading');
        refreshBtn.disabled = false;
      }
    });

    function renderModelDropdown(prefetched) {
      const host = overlay.querySelector(`#${id}-model-dropdown-host`);
      if (!host) return;
      const models = Array.isArray(prefetched) ? prefetched : (state._modelCache || []);
      if (modelDropdownOpen) closeModelDropdown();
      host.innerHTML = '';
      if (models.length === 0) {
        host.innerHTML = `<div class="api-model-dropdown"><div class="api-model-empty">Tap refresh to fetch models.</div></div>`;
        modelDropdownOpen = true;
        return;
      }
      const dd = document.createElement('div');
      dd.className = 'api-model-dropdown';
      dd.innerHTML = models.map((m) => `
        <button type="button" class="api-model-dropdown-item" data-model-id="${escapeAttr(m.id)}">
          ${escapeHtml(m.id)}
        </button>
      `).join('');
      host.appendChild(dd);
      modelDropdownOpen = true;

      dd.addEventListener('click', (ev) => {
        const item = ev.target.closest('[data-model-id]');
        if (!item) return;
        state.model = item.dataset.modelId;
        modelInput.value = state.model;
        closeModelDropdown();
        applyContextSuggestion();
      });
    }

    function closeModelDropdown() {
      const host = overlay.querySelector(`#${id}-model-dropdown-host`);
      if (host) host.innerHTML = '';
      modelDropdownOpen = false;
    }

    // Close model dropdown when clicking outside the row.
    document.addEventListener('mousedown', (ev) => {
      if (!modelDropdownOpen) return;
      const host = overlay.querySelector(`#${id}-model-dropdown-host`);
      if (host && !host.contains(ev.target) && ev.target !== modelInput && !ev.target.closest(`#${id}-model-refresh`)) {
        closeModelDropdown();
      }
    });

    setTimeout(() => {
      nameInput.focus();
      if (nameInput.value) nameInput.select();
    }, 0);
  });
}

/**
 * Decide which preset chip is "active" given the current protocol +
 * baseUrl combo. Returns the preset id or null. Used only when editing
 * an existing API so its chip lights up correctly.
 */
function detectActivePreset(initial) {
  const protocol = API_PROTOCOLS.includes(initial.protocol) ? initial.protocol : 'openai';
  const baseUrl = (initial.baseUrl || '').trim();
  // Exact match against known presets, or fall through to null if the
  // URL has been edited away from any preset's baseUrl.
  if (!protocol || !baseUrl) return null;
  const preset = PRESETS.find((p) => p.protocol === protocol && p.baseUrl === baseUrl);
  return preset ? preset.id : null;
}

function formatTemp(t) {
  const n = Number(t);
  if (!Number.isFinite(n)) return '1.0';
  return n.toFixed(1);
}

/**
 * Best-effort model list fetch. We support:
 *   - OpenAI / DeepSeek / OpenRouter / Grok / custom-OpenAI:
 *       GET {baseUrl}/models  →  { data: [{ id }] } (OpenAI shape)
 *   - Anthropic / Claude / custom-Anthropic:
 *       GET {baseUrl}/v1/models  →  { data: [{ id }] }
 *   - Gemini / custom-Gemini:
 *       GET {baseUrl}/models?key={apiKey}  →  { models: [{ name }] }
 *
 * The baseUrl may omit a trailing /v1; we ask the user-typed value as-is,
 * so callers get whatever path they configured.
 */
async function fetchModels(state) {
  const protocol = state.protocol;
  const baseUrl = (state.baseUrl || '').replace(/\/+$/, '');
  const apiKey = state.apiKey;

  // Always talk to baseUrl + provider-specific path. We don't pull the
  // preset's default path because the user may have overridden the URL.
  let url;
  let headers = {};
  let parse = (j) => [];

  if (protocol === 'openai') {
    url = `${baseUrl}/models`;
    headers = { Authorization: `Bearer ${apiKey}` };
    parse = (j) => Array.isArray(j && j.data) ? j.data.map((m) => ({ id: m.id })) : [];
  } else if (protocol === 'anthropic') {
    url = `${baseUrl}/v1/models`;
    headers = {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    };
    parse = (j) => Array.isArray(j && j.data) ? j.data.map((m) => ({ id: m.id || m.name })) : [];
  } else if (protocol === 'gemini') {
    url = `${baseUrl}/models?key=${encodeURIComponent(apiKey)}`;
    parse = (j) => Array.isArray(j && j.models) ? j.models.map((m) => ({ id: m.name.replace(/^models\//, '') })) : [];
  } else {
    throw new Error('unknown protocol');
  }

  const res = await fetch(url, { method: 'GET', headers });
  if (!res.ok) {
    const err = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status} ${err.slice(0, 80)}`);
  }
  const json = await res.json().catch(() => ({}));
  const models = parse(json).filter((m) => m.id);
  // Stable sort so the dropdown is predictable.
  models.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  return models;
}

function closeExistingApiDetailDialog() {
  const existing = document.querySelector('.dialog-overlay .dialog-api-detail');
  if (existing) {
    const overlay = existing.closest('.dialog-overlay');
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
  }
}

function escapeAttr(s) {
  return escapeHtml(s).replace(/"/g, '&quot;');
}

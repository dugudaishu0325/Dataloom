// js/services/api.js - Provider network layer
//
// Talks to OpenAI-compatible / Anthropic / Gemini endpoints and returns
// parsed JSON. Pure helpers (endpoint / request shape / JSON extraction /
// error classification) are unit-tested in tests/aiStructurer.test.mjs;
// only callApiForJson touches the network.

const DEFAULT_TIMEOUT_MS = 60000;
const ANTHROPIC_VERSION = '2023-06-01';
const ANTHROPIC_MAX_TOKENS = 4096;
// Reasoning budget reserved when the user enables the Thinking toggle on
// an Anthropic API. max_tokens must stay comfortably above budget +
// expected output, hence the 4096 default ceiling.
const ANTHROPIC_THINKING_BUDGET = 1024;
// Shorter ceiling for the dialog Test button: a connectivity probe should
// fail fast rather than hang for a full minute.
export const TEST_TIMEOUT_MS = 25000;

/* ============================================================
   Endpoint + request shape
   ============================================================ */

/**
 * Build the chat-completions URL for an API record.
 * @param {object} api { protocol, baseUrl, model, apiKey }
 * @returns {string}
 */
export function buildEndpoint(api) {
  const protocol = (api && api.protocol) || 'openai';
  const base = String((api && api.baseUrl) || '').replace(/\/+$/, '');
  if (protocol === 'anthropic') {
    return `${base}/v1/messages`;
  }
  if (protocol === 'gemini') {
    const model = encodeURIComponent(String((api && api.model) || '').trim());
    const key = encodeURIComponent(String((api && api.apiKey) || ''));
    return `${base}/models/${model}:generateContent?key=${key}`;
  }
  // openai + compatibles
  return `${base}/chat/completions`;
}

function requireConfig(api) {
  const baseUrl = String((api && api.baseUrl) || '').trim();
  if (!baseUrl) {
    const err = new Error('Missing base URL. Set it in Settings → API.');
    err.kind = 'config';
    throw err;
  }
  const apiKey = String((api && api.apiKey) || '').trim();
  if (!apiKey) {
    const err = new Error('Missing API key. Set it in Settings → API.');
    err.kind = 'config';
    throw err;
  }
}

function resolveTemperature(api, fallback) {
  const n = Number(api && api.temperature);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Build the fetch params for a chat request. `api.stream` / `api.thinking`
 * are read here so the dialog toggles actually reach the wire:
 *   - openai:     body.stream, plus stream_options when streaming
 *   - anthropic:  body.stream, plus thinking block when thinking is on
 *   - gemini:     generationConfig.thinkingConfig when thinking is on
 * Callers that need strict JSON (structureSingle/Batch, connectivity Test)
 * pass opts.stream === false to force a non-streaming request.
 * @param {object} api
 * @param {{system:string, user:string}} prompt
 * @param {{stream?:boolean}} [opts]
 * @returns {{method:string, headers:object, body:object}}
 */
export function buildChatRequest(api, prompt = {}, opts = {}) {
  requireConfig(api);
  const protocol = (api && api.protocol) || 'openai';
  const system = prompt.system == null ? '' : String(prompt.system);
  const user = prompt.user == null ? '' : String(prompt.user);
  // Default to the stored toggle; an explicit opts.stream overrides it so
  // structured calls can force `false` even when the user enabled stream.
  const wantStream = opts && Object.prototype.hasOwnProperty.call(opts, 'stream')
    ? !!opts.stream
    : !!api.stream;
  const wantThinking = !!api.thinking;

  if (protocol === 'anthropic') {
    const headers = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': String(api.apiKey || ''),
        'anthropic-version': ANTHROPIC_VERSION,
        // Required for browser-direct Anthropic calls (their CORS policy
        // rejects browser requests without this header).
        'anthropic-dangerous-direct-browser-access': 'true',
      },
    };
    const body = {
      model: String(api.model || ''),
      system,
      messages: [{ role: 'user', content: user }],
      max_tokens: ANTHROPIC_MAX_TOKENS,
      temperature: resolveTemperature(api, 1.0),
      stream: wantStream,
    };
    if (wantThinking) {
      body.thinking = { type: 'enabled', budget_tokens: ANTHROPIC_THINKING_BUDGET };
      // The thinking budget consumes output tokens; keep the ceiling above
      // budget + a usable reply window. Anthropic rejects max_tokens <=
      // budget_tokens, so bump the default when needed.
      body.max_tokens = Math.max(ANTHROPIC_MAX_TOKENS, ANTHROPIC_THINKING_BUDGET + 1024);
    }
    return { ...headers, body };
  }

  if (protocol === 'gemini') {
    const body = {
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: {
        temperature: resolveTemperature(api, 1.0),
      },
    };
    if (wantThinking) {
      body.generationConfig.thinkingConfig = { includeThoughts: true };
    }
    if (system && system.trim()) {
      body.systemInstruction = { parts: [{ text: system }] };
    }
    return {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    };
  }

  // openai + compatibles
  const messages = [];
  if (system && system.trim()) {
    messages.push({ role: 'system', content: system });
  } else if (system !== '' || messages.length === 0) {
    // Keep a system entry when the caller explicitly passed one, even if
    // empty — otherwise a prompt with only `user` yields a single message.
    if (system !== '' || user === '') messages.push({ role: 'system', content: system });
  }
  messages.push({ role: 'user', content: user });
  const body = {
    model: String(api.model || ''),
    messages,
    temperature: resolveTemperature(api, 0.2),
    stream: wantStream,
  };
  if (wantStream) {
    // Cheap usage accounting on providers that support it; ignored by
    // those that don't (unknown keys are dropped by strict providers).
    body.stream_options = { include_usage: true };
  }
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${String(api.apiKey || '')}`,
    },
    body,
  };
}

/* ============================================================
   Response parsing
   ============================================================ */

/**
 * Pull the assistant text out of a provider JSON payload.
 * @param {object} api
 * @param {*} json
 * @returns {string}
 */
export function extractResponseText(api, json) {
  if (!json || typeof json !== 'object') return '';
  const protocol = (api && api.protocol) || 'openai';
  try {
    if (protocol === 'anthropic') {
      const blocks = Array.isArray(json.content) ? json.content : [];
      const texts = blocks
        .filter((b) => b && (b.type === 'text' || typeof b.text === 'string'))
        .map((b) => String(b.text == null ? '' : b.text));
      return texts.join('');
    }
    if (protocol === 'gemini') {
      const cands = Array.isArray(json.candidates) ? json.candidates : [];
      const first = cands[0];
      const parts = first && first.content && Array.isArray(first.content.parts)
        ? first.content.parts
        : [];
      return parts.map((p) => String((p && p.text) == null ? '' : p.text)).join('');
    }
    // openai + compatibles
    const choices = Array.isArray(json.choices) ? json.choices : [];
    const first = choices[0];
    if (!first) return '';
    if (first.message && first.message.content != null) return String(first.message.content);
    if (first.text != null) return String(first.text);
    if (typeof first.content === 'string') return first.content;
    return '';
  } catch (_) {
    return '';
  }
}

/**
 * Slice the first JSON value (object or array) out of a larger string.
 * @param {string} text
 * @returns {string|null}
 */
export function sliceJson(text) {
  if (text == null) return null;
  const str = String(text);
  if (!str) return null;
  const braceIdx = str.indexOf('{');
  const bracketIdx = str.indexOf('[');
  if (braceIdx === -1 && bracketIdx === -1) return null;
  let start = braceIdx;
  let endChar = '}';
  if (bracketIdx !== -1 && (braceIdx === -1 || bracketIdx < braceIdx)) {
    start = bracketIdx;
    endChar = ']';
  } else {
    start = braceIdx;
    endChar = '}';
  }
  const end = str.lastIndexOf(endChar);
  if (end === -1 || end < start) return null;
  return str.slice(start, end + 1);
}

/**
 * Drop trailing commas before } / ] so slightly-off model output parses.
 * @param {string} text
 * @returns {string}
 */
export function repairTrailingCommas(text) {
  return String(text == null ? '' : text).replace(/,(\s*[}\]])/g, '$1');
}

/**
 * Extract the first JSON value from a model reply.
 * Handles bare JSON, fenced blocks, prose around JSON, trailing commas.
 * @param {*} raw
 * @returns {*|undefined}
 */
export function extractJson(raw) {
  if (raw == null) return undefined;
  if (typeof raw === 'object') return raw;
  let text = String(raw).trim();
  if (!text) return undefined;
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
    if (!text) return undefined;
  }
  try {
    return JSON.parse(text);
  } catch (_) {
    // fall through to slicing
  }
  const sliced = sliceJson(text);
  if (!sliced) return undefined;
  try {
    return JSON.parse(sliced);
  } catch (_) {
    // try trailing-comma repair
  }
  try {
    return JSON.parse(repairTrailingCommas(sliced));
  } catch (_) {
    return undefined;
  }
}

/* ============================================================
   Error classification
   ============================================================ */

function collectErrorMessages(err) {
  const out = [];
  const seen = new Set();
  let cur = err;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    if (typeof cur === 'string') {
      out.push(cur);
      break;
    }
    if (cur.message != null) out.push(String(cur.message));
    cur = cur.cause;
    if (typeof cur === 'string') {
      out.push(cur);
      break;
    }
  }
  return out.join('\n');
}

/**
 * Classify a fetch-level failure into a short reason.
 * @param {*} err
 * @returns {{reason:string, message:string}}
 */
export function classifyNetworkError(err) {
  const message = err == null ? '' : collectErrorMessages(err);
  const blob = message || String(err == null ? '' : err);
  const test = (re) => re.test(blob);
  let reason = 'unknown';
  if (test(/ERR_HTTP2_PROTOCOL_ERROR/i)) reason = 'http2';
  else if (test(/ERR_CONNECTION_CLOSED|CONNECTION_CLOSED|socket hang up|connection closed/i)) reason = 'closed';
  else if (test(/ERR_CONNECTION_RESET|ECONNRESET/i)) reason = 'reset';
  else if (test(/ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/i)) reason = 'dns';
  else if (test(/ERR_CERT|CERT_AUTHORITY_INVALID|TLS|SSL/i)) reason = 'tls';
  else if (test(/ERR_TIMED_OUT|ETIMEDOUT|TIMEDOUT/i)) reason = 'timeout';
  else if (test(/aborted|AbortError|TIMEOUT/i) && test(/abort|timeout/i)) reason = 'timeout';
  else if (test(/Failed to fetch|NetworkError|Network request failed|Load failed/i)) reason = 'cors';
  return { reason, message: blob };
}

/**
 * Turn a classified reason into a user-facing message.
 * @param {{reason:string, label?:string, status?:number}} info
 * @returns {string}
 */
export function networkErrorMessage(info = {}) {
  const reason = (info && info.reason) || 'unknown';
  const label = (info && info.label) || '';
  const suffix = label ? ` (${label})` : '';
  switch (reason) {
    case 'http2':
      return `HTTP/2 connection error${suffix}. The connection was interrupted — please retry.`;
    case 'closed':
      return `Connection closed by the server${suffix}. Check the base URL (no extra /v1, https), the provider status, then retry — this is not a CORS setting issue.`;
    case 'reset':
      return `Connection was reset${suffix}. The server closed the connection — please retry.`;
    case 'dns':
      return `DNS lookup failed${suffix}. Check the base URL and your network connection.`;
    case 'tls':
      return `TLS / certificate error${suffix}. The secure connection could not be established.`;
    case 'timeout':
      return `Request timed out${suffix}. The model took too long — please retry.`;
    case 'cors':
      return `Network / CORS error${suffix}. The browser blocked the request — check your network and CORS settings, then retry.`;
    case 'auth':
      return `Authentication failed${suffix} (HTTP ${info.status || ''}). Check the API key in Settings → API.`.replace(' (HTTP ).', '.');
    case 'http':
      return `Request failed${suffix} (HTTP ${info.status || 'error'}). ${info.detail ? String(info.detail).slice(0, 200) : 'Please retry.'}`;
    default:
      return `Request failed${suffix}. ${info.detail ? String(info.detail).slice(0, 200) : 'Please check your network and API settings, then retry.'}`;
  }
}

/* ============================================================
   Shared request pipeline
   ============================================================ */

/**
 * POST a chat request and return the raw reply text. Both callApiForJson and
 * callApiForText go through here so timeout / abort / error classification
 * live in exactly one place.
 *
 * @param {object} api
 * @param {object} req  Output of buildChatRequest().
 * @param {object} opts { signal?, timeoutMs? }
 * @returns {Promise<string>}
 */
async function requestReplyText(api, req, opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timeoutId = null;
  const onExternalAbort = () => controller.abort();
  const external = opts.signal;
  if (external) {
    if (external.aborted) controller.abort();
    else if (typeof external.addEventListener === 'function') {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  try {
    res = await fetch(buildEndpoint(api), {
      method: req.method,
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal: controller.signal,
    });
  } catch (err) {
    if (timeoutId) clearTimeout(timeoutId);
    if (external && typeof external.removeEventListener === 'function') {
      try { external.removeEventListener('abort', onExternalAbort); } catch (_) { /* noop */ }
    }
    const classified = classifyNetworkError(err);
    const error = new Error(networkErrorMessage({ reason: classified.reason, label: api && api.name }));
    error.kind = 'network';
    error.reason = classified.reason;
    error.cause = err;
    throw error;
  }
  if (timeoutId) clearTimeout(timeoutId);
  if (external && typeof external.removeEventListener === 'function') {
    try { external.removeEventListener('abort', onExternalAbort); } catch (_) { /* noop */ }
  }

  if (!res.ok) {
    let detail = '';
    try {
      detail = await res.text();
    } catch (_) {
      detail = '';
    }
    const status = res.status;
    if (status === 401 || status === 403) {
      const error = new Error(networkErrorMessage({ reason: 'auth', label: api && api.name, status }));
      error.kind = 'auth';
      error.status = status;
      error.detail = detail;
      throw error;
    }
    const error = new Error(networkErrorMessage({ reason: 'http', label: api && api.name, status, detail }));
    error.kind = 'http';
    error.status = status;
    error.detail = detail;
    throw error;
  }

  let json;
  try {
    json = await res.json();
  } catch (err) {
    const error = new Error('The API did not return valid JSON. Please retry.');
    error.kind = 'http';
    error.cause = err;
    throw error;
  }

  const text = extractResponseText(api, json);
  if (!text || !String(text).trim()) {
    const error = new Error('The model returned an empty reply. Please retry.');
    error.kind = 'http';
    throw error;
  }
  return String(text);
}

/* ============================================================
   High-level calls
   ============================================================ */

/**
 * POST a prompt and return the parsed JSON payload.
 * Structured calls force a non-streaming request (opts.stream === false
 * is the default here) so a user-enabled Streaming toggle can't turn the
 * reply into SSE that res.json() cannot parse.
 * @param {object} api
 * @param {{system:string, user:string}} prompt
 * @param {{signal?:AbortSignal, timeoutMs?:number, stream?:boolean}} [opts]
 * @returns {Promise<*>}
 */
export async function callApiForJson(api, prompt, opts = {}) {
  const wantStream = opts && Object.prototype.hasOwnProperty.call(opts, 'stream')
    ? !!opts.stream
    : false;
  const req = buildChatRequest(api, prompt, { stream: wantStream });
  const text = await requestReplyText(api, req, opts);
  const parsed = extractJson(text);
  if (parsed === undefined) {
    const error = new Error('The model did not return valid JSON. Please retry.');
    error.kind = 'http';
    throw error;
  }
  return parsed;
}

/**
 * POST a chat prompt and return the reply as plain text (no JSON parsing).
 * Used by the fullscreen-editor AI chat for free-text rewrites. Streaming is
 * forced off so res.json() always receives a complete payload; opts.messages
 * may carry prior user/assistant turns for multi-turn context.
 *
 * @param {object} api
 * @param {{system:string, user:string, messages?:Array<{role:string,content:string}>}} prompt
 * @param {{signal?:AbortSignal, timeoutMs?:number}} [opts]
 * @returns {Promise<string>}
 */
export async function callApiForText(api, prompt, opts = {}) {
  const req = buildChatRequest(api, prompt, { stream: false });
  const history = Array.isArray(prompt && prompt.messages) ? prompt.messages : [];
  // buildChatRequest only understands { system, user }; append native turns
  // for providers whose wire format accepts a role-tagged message array.
  if (history.length > 0 && ((api && api.protocol) || 'openai') !== 'anthropic'
      && ((api && api.protocol) || 'openai') !== 'gemini') {
    const userTurn = req.body.messages.pop();
    req.body.messages.push(...history.slice(0, -1).map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content == null ? '' : m.content),
    })));
    req.body.messages.push(userTurn);
  }
  return requestReplyText(api, req, opts);
}

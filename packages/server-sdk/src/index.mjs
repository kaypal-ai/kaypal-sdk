// @kaypal/server-sdk
//
// Minimal server-side HTTP SDK for the Kaypal Open Platform. Node >= 22,
// ESM only, zero runtime dependencies.
//
// Frozen minimal call surface (see examples/server-client.mjs and DOC03/DOC07):
//   createClient({ baseUrl, apiKey, fetchImpl })
//     -> { listModels(), chat({ text, model, requestId }) }
//
// Billable text chat reuses exactly one caller-retained requestId for one
// logical operation. The tenant token exchange is an internal step of a single
// chat call, not a login / credential-issuance SDK. The SDK never automatically
// retries a billable POST and never sends the long-lived tenant key anywhere but
// the Authorization: Bearer header of this client's own requests.
//
// Successful responses are projected onto the frozen public DTOs (models /
// non-streaming chat / billing summary) instead of being passed through. Unknown
// credential, context, rawError, debug or diagnostic fields are dropped, and
// validation happens before any property of a parsed success body is read.

const DEFAULT_BASE_URL = 'http://127.0.0.1:3300';
const DEFAULT_MODEL = 'kaypal-general';
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_TOKENS = 128;

// Only these exact hostnames are treated as loopback. Suffix-similar hostnames
// such as "localhost.example.com" are remote and therefore require HTTPS.
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

// Explicit frozen public error vocabulary, taken from the actual server
// branches (external-gateway-auth.ts, the models/token/chat routes and the chat
// handler). Only these literal labels may ever be re-exposed. Arbitrary
// token-shaped strings, reflected Key/Context values and raw diagnostics are
// not members of these sets and are therefore dropped instead of surfaced.
const KNOWN_ERROR_TYPES = new Set([
  'invalid_request_error',
  'permission_error',
  'billing_error',
  'billing_idempotency_replay',
  'billing_user_required',
  'server_error',
]);

const KNOWN_ERROR_CODES = new Set([
  // external-gateway-auth.ts
  'invalid_api_key',
  'invalid_app_credential',
  'invalid_kaypal_context',
  'credential_context_mismatch',
  'credential_tenant_denied',
  // routes
  'kaypal_context_required',
  'TENANT_KEY_REQUIRED',
  'AUTHZ_TENANT_FORBIDDEN',
  // chat handler
  'provider_not_allowed',
  'model_not_allowed',
]);

/**
 * Safe, enumerable error shape. Only normalized information is exposed:
 * status, a known public type, an optional real backend code, the logical
 * requestId and whether the billable outcome is uncertain. Raw response bodies,
 * headers, keys, contexts, prompts, causes and settlement diagnostics are never
 * attached.
 */
export class KaypalSdkError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'KaypalSdkError';
    if (typeof details.status === 'number') this.status = details.status;
    if (typeof details.type === 'string') this.type = details.type;
    if (typeof details.code === 'string') this.code = details.code;
    if (typeof details.requestId === 'string') this.requestId = details.requestId;
    this.outcomeUncertain = Boolean(details.outcomeUncertain);
  }
}

function normalizeBaseUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new KaypalSdkError('baseUrl must be an absolute http(s) URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new KaypalSdkError('baseUrl must use http: or https:.');
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== '' && url.pathname !== '/')
  ) {
    throw new KaypalSdkError(
      'baseUrl must be a bare origin without credentials, path, query, or fragment.',
    );
  }
  if (url.protocol === 'http:' && !LOOPBACK_HOSTNAMES.has(url.hostname)) {
    throw new KaypalSdkError('Use HTTPS for any non-loopback baseUrl.');
  }
  return url;
}

function assertApiKey(apiKey) {
  if (typeof apiKey !== 'string' || apiKey.length === 0 || apiKey.trim().length === 0) {
    throw new KaypalSdkError(
      'apiKey must be a non-empty tenant key supplied from private server-side configuration.',
    );
  }
  if (/[\r\n]/.test(apiKey)) {
    throw new KaypalSdkError('apiKey must not contain line breaks.');
  }
}

// Only a literal member of the frozen vocabulary is retained. `forbidden` holds
// values that must never be echoed even if they collided with a known label
// (the current Key and the issued Context). This keeps real optional-code
// semantics without trusting arbitrary token-shaped server strings.
function knownLabel(value, vocabulary, forbidden) {
  if (typeof value !== 'string') return undefined;
  if (!vocabulary.has(value)) return undefined;
  if (forbidden && forbidden.has(value)) return undefined;
  return value;
}

function safeEnvelopeFields(parsed, status, forbidden) {
  // Never surface server-provided diagnostics from a 5xx response, even a
  // known-looking one; a 503 signing failure is not re-exposed here.
  if (status >= 500) return {};
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const error = parsed.error;
  if (error === null || typeof error !== 'object' || Array.isArray(error)) return {};
  return {
    type: knownLabel(error.type, KNOWN_ERROR_TYPES, forbidden),
    code: knownLabel(error.code, KNOWN_ERROR_CODES, forbidden),
  };
}

function isAbortError(error) {
  const name = error && typeof error === 'object' ? error.name : undefined;
  return name === 'AbortError' || name === 'TimeoutError';
}

function transportError(error, { requestId, billable }) {
  const message = isAbortError(error)
    ? 'The request timed out or was aborted; the outcome is uncertain and no automatic retry was attempted.'
    : 'The network request failed; the outcome is uncertain and no automatic retry was attempted.';
  return new KaypalSdkError(message, { requestId, outcomeUncertain: Boolean(billable) });
}

function httpError(status, parsed, { requestId, billable, forbidden }) {
  const { type, code } = safeEnvelopeFields(parsed, status, forbidden);
  const label = code ? ` (${code})` : type ? ` (${type})` : '';
  const message = `API returned HTTP ${status}${label}; no automatic retry was attempted.`;
  const outcomeUncertain = Boolean(billable) && (status === 409 || status >= 500);
  return new KaypalSdkError(message, { status, type, code, requestId, outcomeUncertain });
}

function protocolError(message, { status, requestId, billable }) {
  return new KaypalSdkError(message, {
    status,
    requestId,
    outcomeUncertain: Boolean(billable),
  });
}

function isJsonContentType(contentType) {
  if (typeof contentType !== 'string') return false;
  const mime = contentType.split(';', 1)[0].trim().toLowerCase();
  return mime === 'application/json' || /^application\/[\w.-]+\+json$/.test(mime);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// --- Model list projection -------------------------------------------------
// Only the documented fields are kept. Row identity (string id, object:'model')
// is required; supported optional fields are type-checked when present. Unknown
// row/metadata fields are never copied, so raw diagnostics cannot tag along.

function projectModelRow(row, index) {
  if (!isPlainObject(row)) {
    throw protocolError(`Model list row ${index} is not an object.`, { status: 200, billable: false });
  }
  if (typeof row.id !== 'string' || row.id.length === 0) {
    throw protocolError(`Model list row ${index} is missing a non-empty string id.`, {
      status: 200,
      billable: false,
    });
  }
  if (row.object !== 'model') {
    throw protocolError(`Model list row ${index} must have object:'model'.`, {
      status: 200,
      billable: false,
    });
  }

  const out = { id: row.id, object: 'model' };
  if ('created' in row) {
    if (typeof row.created !== 'number' || !Number.isFinite(row.created)) {
      throw protocolError(`Model list row ${index} has a non-numeric created.`, { status: 200, billable: false });
    }
    out.created = row.created;
  }
  if ('owned_by' in row) {
    if (typeof row.owned_by !== 'string') {
      throw protocolError(`Model list row ${index} has a non-string owned_by.`, { status: 200, billable: false });
    }
    out.owned_by = row.owned_by;
  }
  if ('permission' in row) {
    if (!Array.isArray(row.permission)) {
      throw protocolError(`Model list row ${index} has a non-array permission.`, { status: 200, billable: false });
    }
    // The frozen models route emits permission:[] and there is no documented
    // safe member schema. Copy the real empty array; reject any non-empty
    // structure instead of returning arbitrary nested unknown objects.
    if (row.permission.length > 0) {
      throw protocolError(`Model list row ${index} has an unsupported non-empty permission structure.`, {
        status: 200,
        billable: false,
      });
    }
    out.permission = [];
  }
  if ('root' in row) {
    if (typeof row.root !== 'string') {
      throw protocolError(`Model list row ${index} has a non-string root.`, { status: 200, billable: false });
    }
    out.root = row.root;
  }
  if ('parent' in row) {
    if (row.parent !== null && typeof row.parent !== 'string') {
      throw protocolError(`Model list row ${index} has an invalid parent.`, { status: 200, billable: false });
    }
    out.parent = row.parent;
  }
  if ('metadata' in row) {
    if (!isPlainObject(row.metadata)) {
      throw protocolError(`Model list row ${index} has a non-object metadata.`, { status: 200, billable: false });
    }
    const metadata = {};
    if ('description' in row.metadata) {
      if (typeof row.metadata.description !== 'string') {
        throw protocolError(`Model list row ${index} metadata.description must be a string.`, {
          status: 200,
          billable: false,
        });
      }
      metadata.description = row.metadata.description;
    }
    out.metadata = metadata;
  }
  return out;
}

function projectModelList(value) {
  if (!isPlainObject(value) || value.object !== 'list' || !Array.isArray(value.data)) {
    throw protocolError('Model list response did not match the expected shape.', {
      status: 200,
      billable: false,
    });
  }
  return { object: 'list', data: value.data.map((row, index) => projectModelRow(row, index)) };
}

function assertContextResponse(value) {
  return (
    isPlainObject(value) &&
    value.ok === true &&
    typeof value.contextToken === 'string' &&
    value.contextToken.length > 0
  );
}

// --- Chat completion projection --------------------------------------------
// The parsed success body is validated before any field is read, then mapped
// onto the frozen non-streaming DTO. billing is handled separately so its raw
// settlement diagnostic can be observed (for the review flag) but never copied.

function projectChoice(choice, index, requestId) {
  if (!isPlainObject(choice)) {
    throw protocolError(`Chat choice ${index} is not an object.`, { status: 200, requestId, billable: true });
  }
  if (typeof choice.index !== 'number' || !Number.isFinite(choice.index)) {
    throw protocolError(`Chat choice ${index} has a non-numeric index.`, { status: 200, requestId, billable: true });
  }
  const message = choice.message;
  if (!isPlainObject(message)) {
    throw protocolError(`Chat choice ${index} is missing a message object.`, { status: 200, requestId, billable: true });
  }
  if (message.role !== 'assistant') {
    throw protocolError(`Chat choice ${index} message.role must be 'assistant'.`, {
      status: 200,
      requestId,
      billable: true,
    });
  }
  if (typeof message.content !== 'string') {
    throw protocolError(`Chat choice ${index} message.content must be a string.`, {
      status: 200,
      requestId,
      billable: true,
    });
  }
  const out = { index: choice.index, message: { role: 'assistant', content: message.content } };
  if ('finish_reason' in choice) {
    if (choice.finish_reason !== null && typeof choice.finish_reason !== 'string') {
      throw protocolError(`Chat choice ${index} has an invalid finish_reason.`, {
        status: 200,
        requestId,
        billable: true,
      });
    }
    out.finish_reason = choice.finish_reason;
  }
  return out;
}

function projectUsage(usage, requestId) {
  if (!isPlainObject(usage)) {
    throw protocolError('Chat completion usage must be an object.', { status: 200, requestId, billable: true });
  }
  const out = {};
  for (const key of ['prompt_tokens', 'completion_tokens', 'total_tokens']) {
    if (typeof usage[key] !== 'number' || !Number.isFinite(usage[key])) {
      throw protocolError(`Chat completion usage.${key} must be a number.`, {
        status: 200,
        requestId,
        billable: true,
      });
    }
    out[key] = usage[key];
  }
  return out;
}

function projectAdjustment(adjustment) {
  if (!isPlainObject(adjustment)) return null;
  const { type, amount } = adjustment;
  if (type !== 'deduction' && type !== 'refund' && type !== 'none') return null;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  const out = { type, amount };
  if (typeof adjustment.id === 'string') out.id = adjustment.id;
  return out;
}

// Keep only documented, well-typed billing summary fields. Anything unknown or
// mistyped is dropped; the raw settlementError marker is never copied.
function projectBilling(billing) {
  const out = {};
  for (const key of ['entropyDeducted', 'entropyPrecharged', 'balanceAfter']) {
    if (key in billing) {
      const value = billing[key];
      if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    }
  }
  if (typeof billing.transactionId === 'string') out.transactionId = billing.transactionId;
  if (typeof billing.policyVersion === 'string') out.policyVersion = billing.policyVersion;
  if ('adjustment' in billing) {
    const adjustment = projectAdjustment(billing.adjustment);
    if (adjustment) out.adjustment = adjustment;
  }
  return out;
}

function projectChatResult(raw, { requestId }) {
  // Guard the parsed success shape before reading any property. A JSON null /
  // primitive / array body becomes a normalized protocol error (status 200,
  // logical requestId, uncertain billable outcome) instead of a native
  // TypeError, and never triggers a retry.
  if (!isPlainObject(raw) || raw.object !== 'chat.completion') {
    throw protocolError('Chat completion response did not match the minimal success shape.', {
      status: 200,
      requestId,
      billable: true,
    });
  }
  if (typeof raw.id !== 'string' || raw.id.length === 0) {
    throw protocolError('Chat completion id must be a non-empty string.', { status: 200, requestId, billable: true });
  }
  if (typeof raw.created !== 'number' || !Number.isFinite(raw.created)) {
    throw protocolError('Chat completion created must be a number.', { status: 200, requestId, billable: true });
  }
  if (typeof raw.model !== 'string' || raw.model.length === 0) {
    throw protocolError('Chat completion model must be a non-empty string.', { status: 200, requestId, billable: true });
  }
  if (!Array.isArray(raw.choices) || raw.choices.length === 0) {
    throw protocolError('Chat completion choices must be a non-empty array.', { status: 200, requestId, billable: true });
  }

  const choices = raw.choices.map((choice, index) => projectChoice(choice, index, requestId));
  const usage = projectUsage(raw.usage, requestId);
  const result = {
    id: raw.id,
    object: 'chat.completion',
    created: raw.created,
    model: raw.model,
    choices,
    usage,
  };

  let settlementNeedsReview;
  if (!('billing' in raw)) {
    settlementNeedsReview = true;
  } else if (raw.billing === null) {
    result.billing = null;
    settlementNeedsReview = true;
  } else if (!isPlainObject(raw.billing)) {
    // Unexpected billing type: never pass it through, but stay nullable/review.
    result.billing = null;
    settlementNeedsReview = true;
  } else {
    // The server emits both a six-field normal summary and a three-field
    // settlement-failure fallback; both always carry these three core safe
    // fields. An empty or entirely wrong-typed summary is not evidence of a
    // clean settlement, so it must never be presented as settled.
    const projectedBilling = projectBilling(raw.billing);
    const usable =
      typeof projectedBilling.entropyDeducted === 'number' &&
      typeof projectedBilling.balanceAfter === 'number' &&
      typeof projectedBilling.transactionId === 'string';
    if (!usable) {
      result.billing = null;
      settlementNeedsReview = true;
    } else {
      // Presence of the marker (even empty/falsey) means the settlement must be
      // reviewed; the raw marker value is dropped by the projection.
      settlementNeedsReview = Object.prototype.hasOwnProperty.call(raw.billing, 'settlementError');
      result.billing = projectedBilling;
    }
  }
  return { result, settlementNeedsReview };
}

/**
 * Create a minimal server-side client.
 * @param {{ baseUrl?: string, apiKey: string, fetchImpl?: (url: string, init: object) => Promise<object>, timeoutMs?: number }} options
 */
export function createClient(options = {}) {
  const {
    baseUrl = DEFAULT_BASE_URL,
    apiKey,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options;

  const base = normalizeBaseUrl(baseUrl);
  assertApiKey(apiKey);
  if (typeof fetchImpl !== 'function') {
    throw new KaypalSdkError('fetchImpl must be a function (defaults to the global fetch).');
  }
  if (
    typeof timeoutMs !== 'number' ||
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0
  ) {
    throw new KaypalSdkError('timeoutMs must be a positive finite number.');
  }

  // A single logical HTTP request. The caller cannot override headers or body,
  // so the credential and context boundary cannot be bypassed from the outside.
  async function request(requestPath, { method, body, context, requestId, billable } = {}) {
    const url = new URL(requestPath, base);
    const headers = { Authorization: `Bearer ${apiKey}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (context !== undefined) headers['X-Kaypal-Context'] = context;

    // Values that must never be echoed back into an error, even if a server
    // label collided with one of them.
    const forbidden = new Set([apiKey]);
    if (typeof context === 'string' && context.length > 0) forbidden.add(context);

    let response;
    try {
      response = await fetchImpl(url.toString(), {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      // No automatic retry of any kind, especially not for a billable POST.
      throw transportError(error, { requestId, billable });
    }

    const contentType = response.headers.get('content-type');
    const ok = Boolean(response.ok);
    const status = Number(response.status);

    // Content-Type is checked before any JSON parsing.
    if (isJsonContentType(contentType)) {
      let parsed;
      try {
        parsed = await response.json();
      } catch {
        if (!ok) throw httpError(status, null, { requestId, billable, forbidden });
        throw protocolError('API returned a success status with an invalid JSON body.', {
          status,
          requestId,
          billable,
        });
      }
      if (!ok) throw httpError(status, parsed, { requestId, billable, forbidden });
      return parsed;
    }

    if (!ok) throw httpError(status, null, { requestId, billable, forbidden });
    // Non-JSON (HTML, plain text, SSE) can never be treated as a success.
    throw protocolError('API returned a non-JSON success response; reconcile before retrying.', {
      status,
      requestId,
      billable,
    });
  }

  async function listModels() {
    const value = await request('/api/v1/models', { method: 'GET' });
    return projectModelList(value);
  }

  async function chat(input = {}) {
    const { text, model = DEFAULT_MODEL, requestId } = input;
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new KaypalSdkError('chat() requires a non-empty text prompt.');
    }
    if (typeof requestId !== 'string' || requestId.trim().length === 0) {
      throw new KaypalSdkError(
        'chat() requires a caller-retained non-empty requestId for this logical operation.',
      );
    }
    if (typeof model !== 'string' || model.trim().length === 0) {
      throw new KaypalSdkError('chat() model must be a non-empty string.');
    }

    // Internal step of the same logical operation: one tenant token exchange.
    const issued = await request('/api/v1/tenant/token', {
      method: 'POST',
      body: { requestId },
      requestId,
      billable: false,
    });
    if (!assertContextResponse(issued)) {
      throw protocolError('Context token response did not match the expected shape.', {
        status: 200,
        requestId,
        billable: true,
      });
    }

    const rawResult = await request('/api/v1/chat/completions', {
      method: 'POST',
      context: issued.contextToken,
      body: {
        model,
        messages: [{ role: 'user', content: text }],
        stream: false,
        max_tokens: DEFAULT_MAX_TOKENS,
      },
      requestId,
      billable: true,
    });

    // Shape validation happens inside the projection, before any property of a
    // null/invalid parsed body would be read.
    const { result, settlementNeedsReview } = projectChatResult(rawResult, { requestId });
    return { requestId, result, settlementNeedsReview };
  }

  return Object.freeze({ listModels, chat });
}
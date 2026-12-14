// Offline fixtures for examples/server-client.mjs.
//
// Everything here is fake and offline. The key below is intentionally invalid
// and clearly marked as such: it is not a credential and must never be replaced
// with a real one. No request leaves the process because the transport is fully
// injected.

/** A deliberately invalid placeholder key. Not a credential; never use it for anything. */
export const FAKE_INVALID_API_KEY = 'FAKE-INVALID-KEY-NOT-REAL-DO-NOT-USE-0000';

/** Raw diagnostic text used to prove the SDK never surfaces settlement details. */
export const FAKE_SETTLEMENT_DIAGNOSTIC =
  'INTERNAL_SETTLEMENT_SQL_AND_PROVIDER_DIAGNOSTIC_MUST_NOT_LEAK';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function readBody(init) {
  try {
    return init && typeof init.body === 'string' ? JSON.parse(init.body) : {};
  } catch {
    return {};
  }
}

function pathOf(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

/** Records every call so examples/tests can show request counts without network. */
export function createRecordingOfflineFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init && init.method, headers: (init && init.headers) || {}, body: readBody(init) });
    return handler(url, init);
  };
  return { fetchImpl, calls };
}

/** GET /api/v1/models returns a filtered model list. */
export function modelsOnlyFetch() {
  return createRecordingOfflineFetch(async (url, init) => {
    if (init.method === 'GET' && pathOf(url) === '/api/v1/models') {
      return json({
        object: 'list',
        data: [
          {
            id: 'kaypal-general',
            object: 'model',
            created: 1753401600,
            owned_by: 'kaypal',
            permission: [],
            root: 'kaypal-general',
            parent: null,
            metadata: { description: 'General text model (offline fixture).' },
          },
        ],
      });
    }
    return json({ error: { message: 'unexpected route', type: 'invalid_request_error' } }, 404);
  });
}

/** Full success: token exchange then a non-streaming chat completion with settled billing. */
export function successChatFetch() {
  return createRecordingOfflineFetch(async (url, init) => {
    const path = pathOf(url);
    if (init.method === 'POST' && path === '/api/v1/tenant/token') {
      return json({
        ok: true,
        contextToken: 'offline-fake-context-token',
        tokenType: 'bearer',
        keyId: 'offline-fake-key-id',
        usage: { header: 'X-Kaypal-Context', note: 'offline fixture' },
      });
    }
    if (init.method === 'POST' && path === '/api/v1/chat/completions') {
      return json({
        id: 'chatcmpl-offline-1',
        object: 'chat.completion',
        created: 1753401600,
        model: 'kaypal-general',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: '这是离线夹具返回的一句话能力介绍。' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 20, total_tokens: 32 },
        billing: {
          entropyDeducted: 3,
          entropyPrecharged: 4,
          adjustment: -1,
          balanceAfter: 997,
          transactionId: 'offline-tx-1',
          policyVersion: 'offline-fixture',
        },
      });
    }
    return json({ error: { message: 'unexpected route', type: 'invalid_request_error' } }, 404);
  });
}

/** Explicit refusal: the model is not allowed for this key. */
export function refusalFetch() {
  return createRecordingOfflineFetch(async (url, init) => {
    const path = pathOf(url);
    if (init.method === 'POST' && path === '/api/v1/tenant/token') {
      return json({
        ok: true,
        contextToken: 'offline-fake-context-token',
        tokenType: 'bearer',
        keyId: 'offline-fake-key-id',
        usage: { header: 'X-Kaypal-Context', note: 'offline fixture' },
      });
    }
    if (init.method === 'POST' && path === '/api/v1/chat/completions') {
      return json(
        {
          error: {
            message: 'This model is not allowed for the current key.',
            type: 'permission_error',
            code: 'model_not_allowed',
          },
        },
        403,
      );
    }
    return json({ error: { message: 'unexpected route' } }, 404);
  });
}

/** HTTP 200 but the server reported a settlement error; only a safe boolean is shown. */
export function settlementReviewFetch() {
  return createRecordingOfflineFetch(async (url, init) => {
    const path = pathOf(url);
    if (init.method === 'POST' && path === '/api/v1/tenant/token') {
      return json({
        ok: true,
        contextToken: 'offline-fake-context-token',
        tokenType: 'bearer',
        keyId: 'offline-fake-key-id',
        usage: { header: 'X-Kaypal-Context', note: 'offline fixture' },
      });
    }
    if (init.method === 'POST' && path === '/api/v1/chat/completions') {
      return json({
        id: 'chatcmpl-offline-2',
        object: 'chat.completion',
        created: 1753401600,
        model: 'kaypal-general',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: '结果已生成，但结算需要人工核对。' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 8, completion_tokens: 14, total_tokens: 22 },
        billing: {
          entropyDeducted: 4,
          balanceAfter: 996,
          transactionId: 'offline-tx-2',
          settlementError: FAKE_SETTLEMENT_DIAGNOSTIC,
        },
      });
    }
    return json({ error: { message: 'unexpected route' } }, 404);
  });
}
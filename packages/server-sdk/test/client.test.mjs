// Positive-path boundary tests for the public SDK surface.
// Uses the production client and an injected transport only; no network.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, KaypalSdkError } from '@kaypal/server-sdk';

const KEY = 'FAKE-INVALID-TEST-KEY-0000';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function recordingFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body, init });
    const route = routes.find((r) => init.method === r.method && new URL(url).pathname === r.path);
    if (!route) throw new Error(`unexpected route ${init.method} ${url}`);
    return route.respond(init);
  };
  return { fetchImpl, calls };
}

const MODELS_BODY = {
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
      metadata: { description: 'general' },
    },
  ],
};

const TOKEN_BODY = {
  ok: true,
  contextToken: 'test-context-token',
  tokenType: 'bearer',
  keyId: 'test-key-id',
  usage: { header: 'X-Kaypal-Context', note: 'test' },
};

const CHAT_BODY = {
  id: 'chatcmpl-test',
  object: 'chat.completion',
  created: 1753401600,
  model: 'kaypal-general',
  choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
  billing: { transactionId: 'tx-1', entropyDeducted: 2, balanceAfter: 10 },
};

test('listModels performs exactly one GET with a single Key header and no Context', async () => {
  const { fetchImpl, calls } = recordingFetch([
    { method: 'GET', path: '/api/v1/models', respond: () => jsonResponse(MODELS_BODY) },
  ]);
  const client = createClient({ apiKey: KEY, fetchImpl });
  const result = await client.listModels();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.equal(new URL(calls[0].url).pathname, '/api/v1/models');
  assert.equal(new URL(calls[0].url).origin, 'http://127.0.0.1:3300');
  assert.equal(calls[0].headers.Authorization, `Bearer ${KEY}`);
  assert.equal(calls[0].headers['x-kaypal-api-key'], undefined);
  assert.equal(calls[0].headers['X-Kaypal-Context'], undefined);
  assert.equal(calls[0].body, undefined);
  assert.equal(calls[0].init.redirect, 'error');
  assert.ok(calls[0].init.signal, 'a finite AbortSignal is supplied');

  // No fabrication: the server-provided list is passed through untouched.
  assert.deepEqual(result, MODELS_BODY);
});

test('chat performs one token POST then one chat POST with isolated Context and stable requestId', async () => {
  const { fetchImpl, calls } = recordingFetch([
    { method: 'POST', path: '/api/v1/tenant/token', respond: () => jsonResponse(TOKEN_BODY) },
    { method: 'POST', path: '/api/v1/chat/completions', respond: () => jsonResponse(CHAT_BODY) },
  ]);
  const client = createClient({ apiKey: KEY, fetchImpl });
  const outcome = await client.chat({ text: 'hello', requestId: 'op-1' });

  assert.equal(calls.length, 2);
  assert.equal(new URL(calls[0].url).pathname, '/api/v1/tenant/token');
  assert.equal(new URL(calls[1].url).pathname, '/api/v1/chat/completions');
  assert.equal(new URL(calls[0].url).origin, 'http://127.0.0.1:3300');

  // Exactly one Key header form on both calls; never x-kaypal-api-key.
  for (const call of calls) {
    assert.equal(call.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(call.headers['x-kaypal-api-key'], undefined);
    assert.equal(call.headers['Content-Type'], 'application/json');
    assert.equal(call.init.redirect, 'error');
    assert.ok(call.init.signal);
  }

  // Token exchange carries only requestId, and no Context.
  assert.deepEqual(JSON.parse(calls[0].body), { requestId: 'op-1' });
  assert.equal(calls[0].headers['X-Kaypal-Context'], undefined);

  // Exactly the minimal text chat body; Context only on this call; no bypass fields.
  const chatBody = JSON.parse(calls[1].body);
  assert.deepEqual(chatBody, {
    model: 'kaypal-general',
    messages: [{ role: 'user', content: 'hello' }],
    stream: false,
    max_tokens: 128,
  });
  assert.equal(calls[1].headers['X-Kaypal-Context'], 'test-context-token');
  for (const forbidden of ['provider', 'userId', 'user_id', 'user', 'idempotencyKey']) {
    assert.equal(Object.prototype.hasOwnProperty.call(chatBody, forbidden), false);
  }

  // Same requestId across token and chat; result shape; no expiresIn reliance.
  assert.equal(outcome.requestId, 'op-1');
  assert.equal(outcome.result.object, 'chat.completion');
  assert.equal(outcome.settlementNeedsReview, false);

  // The Context token is never echoed back into the public return value.
  assert.equal(JSON.stringify(outcome).includes('test-context-token'), false);
  assert.equal(JSON.stringify(outcome.result).includes('expiresIn'), false);
});

test('chat strips the raw settlement diagnostic and flags review when billing settlement fails', async () => {
  const { fetchImpl, calls } = recordingFetch([
    { method: 'POST', path: '/api/v1/tenant/token', respond: () => jsonResponse(TOKEN_BODY) },
    {
      method: 'POST',
      path: '/api/v1/chat/completions',
      respond: () =>
        jsonResponse({
          ...CHAT_BODY,
          billing: { entropyDeducted: 2, balanceAfter: 10, transactionId: 'tx-2', settlementError: 'RAW_INTERNAL_SETTLEMENT_TEXT' },
        }),
    },
  ]);
  const client = createClient({ apiKey: KEY, fetchImpl });
  const outcome = await client.chat({ text: 'hi', requestId: 'op-2' });

  assert.equal(outcome.settlementNeedsReview, true);
  assert.equal(JSON.stringify(outcome).includes('RAW_INTERNAL_SETTLEMENT_TEXT'), false);
  assert.equal('settlementError' in outcome.result.billing, false);
  assert.equal(outcome.result.billing.transactionId, 'tx-2');
  assert.equal(calls.length, 2, 'no extra request is issued because of settlement needs-review');
});

test('chat treats absent or null billing as needs-review without inventing data', async () => {
  for (const billing of [null, undefined]) {
    const body = { ...CHAT_BODY };
    if (billing === undefined) delete body.billing;
    else body.billing = null;
    const { fetchImpl, calls } = recordingFetch([
      { method: 'POST', path: '/api/v1/tenant/token', respond: () => jsonResponse(TOKEN_BODY) },
      { method: 'POST', path: '/api/v1/chat/completions', respond: () => jsonResponse(body) },
    ]);
    const client = createClient({ apiKey: KEY, fetchImpl });
    const outcome = await client.chat({ text: 'hi', requestId: 'op-3' });
    assert.equal(outcome.settlementNeedsReview, true);
    assert.equal(calls.length, 2);
    if (billing === undefined) {
      assert.equal('billing' in outcome.result, false, 'an absent billing field is not fabricated');
    } else {
      assert.equal(outcome.result.billing, null);
    }
  }
});

test('chat refuses empty text or requestId before any request is sent', async () => {
  const { fetchImpl, calls } = recordingFetch([
    { method: 'GET', path: '/api/v1/models', respond: () => jsonResponse(MODELS_BODY) },
  ]);
  const client = createClient({ apiKey: KEY, fetchImpl });
  await assert.rejects(() => client.chat({ text: '  ', requestId: 'op' }), KaypalSdkError);
  await assert.rejects(() => client.chat({ text: 'hi', requestId: '' }), KaypalSdkError);
  await assert.rejects(() => client.chat({ text: 'hi' }), KaypalSdkError);
  assert.equal(calls.length, 0);
});
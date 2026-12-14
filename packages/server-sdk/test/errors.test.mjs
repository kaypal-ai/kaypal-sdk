// Safe error-handling and DTO-projection tests. Content-Type
// precedence, shape rejection, error-label allow-listing and secret/diagnostic
// suppression. Injected transport only; clearly fake credentials.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, KaypalSdkError } from '@kaypal/server-sdk';

const KEY = 'FAKE-INVALID-TEST-KEY-0000';
const SECRET = 'SECRET_PROMPT_OR_KEY_MUST_NOT_LEAK';
// Token-shaped strings that the previous free-form regex accepted, used here to
// simulate a Key or issued Context being reflected back by a malicious/buggy
// server response.
const REFLECTED_KEY_LIKE = 'FAKE_OFFLINE_INVALID_API_KEY';
const REFLECTED_CONTEXT_LIKE = 'FAKE_OFFLINE_INVALID_CONTEXT';

function rawResponse(body, { status = 200, contentType } = {}) {
  const headers = {};
  if (contentType !== undefined) headers['content-type'] = contentType;
  return new Response(body, { status, headers });
}

function clientWith(respond) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return respond(url, init);
  };
  return { client: createClient({ apiKey: KEY, fetchImpl }), calls };
}

const TOKEN_BODY = {
  ok: true,
  contextToken: 'test-context-token',
  tokenType: 'bearer',
  keyId: 'test-key-id',
  usage: { header: 'X-Kaypal-Context', note: 'test' },
};

function chatBody(overrides = {}) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: 1753401600,
    model: 'kaypal-general',
    choices: [
      { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
    billing: null,
    ...overrides,
  };
}

function chatResponder(chatResponse) {
  return (url, init) => {
    if (new URL(url).pathname === '/api/v1/tenant/token') {
      return rawResponse(JSON.stringify(TOKEN_BODY), { contentType: 'application/json' });
    }
    return chatResponse(init);
  };
}

test('HTML success status is not treated as success and never echoes the body', async () => {
  const { client } = clientWith(() =>
    rawResponse(`<html><body>${SECRET}</body></html>`, { status: 200, contentType: 'text/html' }),
  );
  await assert.rejects(() => client.listModels(), (error) => {
    assert.ok(error instanceof KaypalSdkError);
    assert.equal(error.status, 200);
    assert.equal(JSON.stringify(error).includes(SECRET), false);
    assert.equal(error.message.includes(SECRET), false);
    return true;
  });
});

test('unexpected SSE success is rejected, not parsed as a completion', async () => {
  const { client } = clientWith(() =>
    rawResponse('data: {"object":"chat.completion.chunk"}\n\ndata: [DONE]\n\n', {
      status: 200,
      contentType: 'text/event-stream',
    }),
  );
  await assert.rejects(() => client.listModels(), KaypalSdkError);
});

test('invalid JSON: 4xx is an HTTP error, 200 is a protocol error', async () => {
  const bad = clientWith(() => rawResponse('{not json', { status: 200, contentType: 'application/json' }));
  await assert.rejects(() => bad.client.listModels(), (e) => e instanceof KaypalSdkError && e.status === 200);

  const badServer = clientWith(() => rawResponse('{not json', { status: 500, contentType: 'application/json' }));
  await assert.rejects(() => badServer.client.listModels(), (e) => e instanceof KaypalSdkError && e.status === 500);
});

test('minimal success shape mismatches are rejected despite HTTP 200', async () => {
  const badModels = clientWith(() => rawResponse(JSON.stringify({ object: 'list' }), { contentType: 'application/json' }));
  await assert.rejects(() => badModels.client.listModels(), KaypalSdkError);

  const badChat = clientWith(
    chatResponder(() =>
      rawResponse(JSON.stringify({ object: 'chat.completion', usage: {} }), { contentType: 'application/json' }),
    ),
  );
  await assert.rejects(() => badChat.client.chat({ text: 'hi', requestId: 'op' }), KaypalSdkError);

  const badToken = clientWith(() =>
    rawResponse(JSON.stringify({ ok: true, tokenType: 'bearer' }), { contentType: 'application/json' }),
  );
  await assert.rejects(() => badToken.client.chat({ text: 'hi', requestId: 'op' }), KaypalSdkError);
});

test('known 4xx business codes are retained in the compatible error shape', async () => {
  const withCode = clientWith(() =>
    rawResponse(
      JSON.stringify({ error: { message: 'bad key', type: 'invalid_request_error', code: 'invalid_api_key' } }),
      { status: 401, contentType: 'application/json' },
    ),
  );
  await assert.rejects(() => withCode.client.listModels(), (error) => {
    assert.equal(typeof error.message, 'string');
    assert.equal(error.status, 401);
    assert.equal(error.type, 'invalid_request_error');
    assert.equal(error.code, 'invalid_api_key');
    assert.equal(error.outcomeUncertain, false);
    assert.equal(error.message.includes('bad key'), false, 'raw server message is never echoed');
    return true;
  });

  const withoutCode = clientWith(() =>
    rawResponse(JSON.stringify({ error: { message: 'denied', type: 'permission_error' } }), {
      status: 403,
      contentType: 'application/json',
    }),
  );
  await assert.rejects(() => withoutCode.client.listModels(), (error) => {
    assert.equal(error.status, 403);
    assert.equal(error.type, 'permission_error');
    assert.equal(error.code, undefined, 'a missing code is never fabricated');
    return true;
  });
});

// W02-SEC-01 regression: a token-shaped 4xx type/code is not surfaced just
// because it looks like an identifier; only frozen public labels are retained.
test('4xx code/type that reflect the supplied Key are not surfaced', async () => {
  const { client } = clientWith(() =>
    rawResponse(
      JSON.stringify({ error: { message: 'x', type: 'invalid_request_error', code: REFLECTED_KEY_LIKE } }),
      { status: 401, contentType: 'application/json' },
    ),
  );
  await assert.rejects(() => client.listModels(), (error) => {
    assert.equal(error.type, 'invalid_request_error');
    assert.equal(error.code, undefined, 'a reflected token-shaped value is dropped');
    assert.equal(JSON.stringify(error).includes(REFLECTED_KEY_LIKE), false);
    return true;
  });
});

test('4xx type that reflects the issued Context during chat is not surfaced', async () => {
  const { client, calls } = clientWith((url) => {
    if (new URL(url).pathname === '/api/v1/tenant/token') {
      return rawResponse(
        JSON.stringify({ ...TOKEN_BODY, contextToken: REFLECTED_CONTEXT_LIKE }),
        { contentType: 'application/json' },
      );
    }
    return rawResponse(
      JSON.stringify({ error: { message: 'x', type: REFLECTED_CONTEXT_LIKE } }),
      { status: 409, contentType: 'application/json' },
    );
  });
  await assert.rejects(() => client.chat({ text: 'hi', requestId: 'op-ctx' }), (error) => {
    assert.ok(error instanceof KaypalSdkError);
    assert.equal(error.status, 409);
    assert.equal(error.requestId, 'op-ctx');
    assert.equal(error.type, undefined, 'a reflected Context value is dropped');
    assert.equal(JSON.stringify(error).includes(REFLECTED_CONTEXT_LIKE), false);
    return true;
  });
  assert.equal(calls.length, 2, 'no automatic retry of the billable POST');
});

test('a known label equal to the caller Key is still suppressed (defence in depth)', async () => {
  const fetchImpl = async () =>
    rawResponse(
      JSON.stringify({ error: { message: 'x', type: 'invalid_request_error', code: 'invalid_api_key' } }),
      { status: 401, contentType: 'application/json' },
    );
  // The caller Key literally equals a known code literal here.
  const client = createClient({ apiKey: 'invalid_api_key', fetchImpl });
  await assert.rejects(() => client.listModels(), (error) => {
    assert.equal(error.code, undefined, 'the supplied Key is never echoed, even when it matches a label');
    assert.equal(JSON.stringify(error).includes('invalid_api_key'), false);
    return true;
  });
});

test('a raw settlement/code diagnostic cannot masquerade as a backend code', async () => {
  const { client } = clientWith(() =>
    rawResponse(
      JSON.stringify({ error: { message: 'x', type: 'server_error', code: `${SECRET} SELECT * FROM users` } }),
      { status: 409, contentType: 'application/json' },
    ),
  );
  await assert.rejects(() => client.listModels(), (error) => {
    assert.equal(error.code, undefined);
    assert.equal(JSON.stringify(error).includes(SECRET), false);
    return true;
  });
});

test('5xx never exposes server message/type/code and stays outcome-uncertain for a billable POST', async () => {
  const { client } = clientWith((url) => {
    if (new URL(url).pathname === '/api/v1/tenant/token') {
      return rawResponse(JSON.stringify({ ok: true, contextToken: 'ctx' }), {
        contentType: 'application/json',
      });
    }
    return rawResponse(
      JSON.stringify({
        error: { message: `${SECRET} SQL and provider stack`, type: 'server_error', code: 'internal_diag' },
      }),
      { status: 500, contentType: 'application/json' },
    );
  });
  await assert.rejects(
    () => client.chat({ text: 'hi', requestId: 'op-uncertain' }),
    (error) => {
      assert.equal(error.status, 500);
      assert.equal(error.type, undefined);
      assert.equal(error.code, undefined);
      assert.equal(error.outcomeUncertain, true);
      assert.equal(error.requestId, 'op-uncertain');
      const serialized = JSON.stringify(error);
      assert.equal(serialized.includes(SECRET), false);
      assert.equal(serialized.includes('SQL'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(error, 'cause'), false);
      return true;
    },
  );
});

// W02-API-NULL-ERROR regression: a successful status with a null/primitive JSON
// body must produce a normalized SDK error, keeping the logical requestId.
test('HTTP200 JSON null chat body yields a normalized error with requestId/status/uncertain and no retry', async () => {
  const { client, calls } = clientWith(
    chatResponder(() => rawResponse('null', { contentType: 'application/json' })),
  );
  await assert.rejects(() => client.chat({ text: 'hi', requestId: 'op-null' }), (error) => {
    assert.ok(error instanceof KaypalSdkError, 'not a native TypeError');
    assert.equal(error.name, 'KaypalSdkError');
    assert.equal(error.status, 200);
    assert.equal(error.requestId, 'op-null');
    assert.equal(error.outcomeUncertain, true);
    return true;
  });
  assert.equal(calls.length, 2, 'the billable POST is not retried');
});

test('HTTP200 primitive chat body is likewise rejected as a protocol error', async () => {
  const { client } = clientWith(chatResponder(() => rawResponse('"ok"', { contentType: 'application/json' })));
  await assert.rejects(() => client.chat({ text: 'hi', requestId: 'op-prim' }), (error) => {
    assert.ok(error instanceof KaypalSdkError);
    assert.equal(error.status, 200);
    assert.equal(error.requestId, 'op-prim');
    return true;
  });
});

// W02-SEC-02 regression: unknown top-level and nested fields are dropped.
test('chat success projects documented fields and drops unknown diagnostics', async () => {
  const { client } = clientWith(
    chatResponder(() =>
      rawResponse(
        JSON.stringify(
          chatBody({
            apiKey: REFLECTED_KEY_LIKE,
            contextToken: REFLECTED_CONTEXT_LIKE,
            rawError: SECRET,
            billing: {
              entropyDeducted: 2,
              balanceAfter: 98,
              transactionId: 'tx-1',
              debug: { contextToken: REFLECTED_CONTEXT_LIKE, rawError: SECRET },
            },
          }),
        ),
        { contentType: 'application/json' },
      ),
    ),
  );
  const outcome = await client.chat({ text: 'hi', requestId: 'op-extra' });
  const serialized = JSON.stringify(outcome);
  assert.equal(serialized.includes(REFLECTED_KEY_LIKE), false);
  assert.equal(serialized.includes(REFLECTED_CONTEXT_LIKE), false);
  assert.equal(serialized.includes(SECRET), false);
  assert.equal('apiKey' in outcome.result, false);
  assert.equal('contextToken' in outcome.result, false);
  assert.equal('rawError' in outcome.result, false);
  assert.equal('debug' in outcome.result.billing, false);
  // Legitimate documented data survives the projection.
  assert.equal(outcome.result.id, 'chatcmpl-test');
  assert.equal(outcome.result.model, 'kaypal-general');
  assert.equal(outcome.result.choices[0].message.content, 'ok');
  assert.equal(outcome.result.usage.total_tokens, 3);
  assert.equal(outcome.result.billing.transactionId, 'tx-1');
  assert.equal(outcome.result.billing.balanceAfter, 98);
});

test('models success projects documented fields and drops unknown row/metadata diagnostics', async () => {
  const { client } = clientWith(() =>
    rawResponse(
      JSON.stringify({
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
            metadata: { description: 'general', internalNote: SECRET },
            diagnostic: { apiKey: REFLECTED_KEY_LIKE },
          },
        ],
        apiKey: REFLECTED_KEY_LIKE,
        contextToken: REFLECTED_CONTEXT_LIKE,
        rawError: SECRET,
      }),
      { contentType: 'application/json' },
    ),
  );
  const list = await client.listModels();
  assert.deepEqual(list, {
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
  });
  assert.equal(JSON.stringify(list).includes(SECRET), false);
  assert.equal(JSON.stringify(list).includes(REFLECTED_KEY_LIKE), false);
});

// W02-SEC-02-RESIDUAL regression: a non-empty permission array carrying nested
// unknown fields is rejected; the real empty-array positive control stays.
test('a non-empty permission array with nested unknown fields is rejected', async () => {
  const { client, calls } = clientWith(() =>
    rawResponse(
      JSON.stringify({
        object: 'list',
        data: [
          {
            id: 'kaypal-general',
            object: 'model',
            permission: [
              { apiKey: REFLECTED_KEY_LIKE, contextToken: REFLECTED_CONTEXT_LIKE, rawError: SECRET },
            ],
          },
        ],
      }),
      { contentType: 'application/json' },
    ),
  );
  await assert.rejects(() => client.listModels(), (error) => {
    assert.ok(error instanceof KaypalSdkError);
    const serialized = JSON.stringify(error);
    assert.equal(serialized.includes(REFLECTED_KEY_LIKE), false);
    assert.equal(serialized.includes(REFLECTED_CONTEXT_LIKE), false);
    assert.equal(serialized.includes(SECRET), false);
    return true;
  });
  assert.equal(calls.length, 1, 'a non-billable shape rejection is a single request');
});

// W02-SEC-03 regression: malformed rows/rows-fields/core chat fields rejected.
test('malformed model rows are rejected before exposure', async () => {
  const rows = [null, {}, 'not-a-model', 42, { id: 'x', object: 'not-model' }, { id: '', object: 'model' }];
  for (const row of rows) {
    const { client } = clientWith(() =>
      rawResponse(JSON.stringify({ object: 'list', data: [row] }), { contentType: 'application/json' }),
    );
    await assert.rejects(() => client.listModels(), KaypalSdkError, JSON.stringify(row));
  }
  const badField = clientWith(() =>
    rawResponse(
      JSON.stringify({ object: 'list', data: [{ id: 'x', object: 'model', created: 'soon' }] }),
      { contentType: 'application/json' },
    ),
  );
  await assert.rejects(() => badField.client.listModels(), KaypalSdkError);

  const empty = clientWith(() =>
    rawResponse(JSON.stringify({ object: 'list', data: [] }), { contentType: 'application/json' }),
  );
  assert.deepEqual(await empty.client.listModels(), { object: 'list', data: [] });
});

test('malformed chat core fields are rejected despite HTTP 200', async () => {
  const cases = [
    { id: { diagnostic: SECRET } },
    { model: [] },
    { created: 'soon' },
    { usage: 'not-a-usage-object' },
    { usage: { prompt_tokens: 1, completion_tokens: 2 } },
    { choices: [] },
    { choices: [{ index: 'wrong-type', message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }] },
    { choices: [{ index: 0, message: { role: 'user', content: 'ok' }, finish_reason: 'stop' }] },
    { choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 123 }] },
    { choices: [{ index: 0, message: { role: 'assistant', content: 7 }, finish_reason: 'stop' }] },
  ];
  for (const override of cases) {
    const { client } = clientWith(
      chatResponder(() =>
        rawResponse(JSON.stringify(chatBody(override)), { contentType: 'application/json' }),
      ),
    );
    await assert.rejects(() => client.chat({ text: 'hi', requestId: 'op-shape' }), KaypalSdkError, JSON.stringify(override));
  }
});

// W02-SEC-04 regression: presence (not truthiness) of the marker forces review.
test('any explicitly present settlementError marker forces review, even when empty or falsey', async () => {
  for (const marker of ['', null, false, 0, 'raw diagnostic']) {
    const { client } = clientWith(
      chatResponder(() =>
        rawResponse(
          JSON.stringify(chatBody({ billing: { entropyDeducted: 1, balanceAfter: 99, transactionId: 'tx', settlementError: marker } })),
          { contentType: 'application/json' },
        ),
      ),
    );
    const outcome = await client.chat({ text: 'hi', requestId: 'op-marker' });
    assert.equal(outcome.settlementNeedsReview, true, `marker=${JSON.stringify(marker)}`);
    assert.equal('settlementError' in outcome.result.billing, false);
    assert.equal(JSON.stringify(outcome).includes('raw diagnostic'), false);
    assert.equal(outcome.result.billing.transactionId, 'tx');
  }
});

test('clean controls: settled billing is not flagged, absent/null billing is flagged', async () => {
  const settled = clientWith(
    chatResponder(() =>
      rawResponse(
        JSON.stringify(
          chatBody({
            billing: {
              entropyDeducted: 3,
              entropyPrecharged: 4,
              adjustment: { type: 'refund', amount: 1, id: 'adj-1' },
              balanceAfter: 997,
              transactionId: 'tx-9',
              policyVersion: 'v1',
            },
          }),
        ),
        { contentType: 'application/json' },
      ),
    ),
  );
  const settledOutcome = await settled.client.chat({ text: 'hi', requestId: 'op-settled' });
  assert.equal(settledOutcome.settlementNeedsReview, false);
  assert.deepEqual(settledOutcome.result.billing, {
    entropyDeducted: 3,
    entropyPrecharged: 4,
    adjustment: { type: 'refund', amount: 1, id: 'adj-1' },
    balanceAfter: 997,
    transactionId: 'tx-9',
    policyVersion: 'v1',
  });

  for (const billing of [null, undefined]) {
    const body = chatBody();
    if (billing === undefined) delete body.billing;
    else body.billing = null;
    const { client } = clientWith(
      chatResponder(() => rawResponse(JSON.stringify(body), { contentType: 'application/json' })),
    );
    const outcome = await client.chat({ text: 'hi', requestId: 'op-nullbilling' });
    assert.equal(outcome.settlementNeedsReview, true);
  }
});

// W02-SEC-03-RESIDUAL regression: an empty or wholly wrong-typed billing object
// must not be presented as settled.
test('empty or unusable billing is marked needs-review and never presented as settled', async () => {
  const cases = [
    {},
    { entropyDeducted: 'x', balanceAfter: 'y', transactionId: 7 },
    { entropyDeducted: 1 },
  ];
  for (const billing of cases) {
    const { client } = clientWith(
      chatResponder(() => rawResponse(JSON.stringify(chatBody({ billing })), { contentType: 'application/json' })),
    );
    const outcome = await client.chat({ text: 'hi', requestId: 'op-unusable' });
    assert.equal(outcome.settlementNeedsReview, true, JSON.stringify(billing));
    assert.equal(outcome.result.billing, null);
  }
});

test('errors and results never serialize credentials, Context, prompts or raw bodies', async () => {
  const { client } = clientWith((url) => {
    if (new URL(url).pathname === '/api/v1/tenant/token') {
      return rawResponse(
        JSON.stringify({ ...TOKEN_BODY, contextToken: `CTX-${SECRET}` }),
        { contentType: 'application/json' },
      );
    }
    return rawResponse(
      JSON.stringify(chatBody({ billing: { entropyDeducted: 1, balanceAfter: 99, transactionId: 'tx', settlementError: `${SECRET} ledger` } })),
      { contentType: 'application/json' },
    );
  });
  const outcome = await client.chat({ text: `prompt ${SECRET}`, requestId: 'op-secret' });
  const serialized = JSON.stringify(outcome);
  assert.equal(serialized.includes(SECRET), false, 'raw settlement/prompt text is not returned');
  assert.equal(serialized.includes('CTX-'), false, 'Context is not returned');
  assert.equal(outcome.settlementNeedsReview, true);
});
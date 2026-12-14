// Transport-boundary tests: URL policy, redirect refusal,
// single-send discipline and Context isolation. Injected transport only.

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

test('accepts loopback HTTP and remote HTTPS origins only', () => {
  const fetchImpl = async () => jsonResponse({ object: 'list', data: [] });
  for (const baseUrl of [
    'http://127.0.0.1:3300',
    'http://127.0.0.1:3300/',
    'http://localhost:3300',
    'http://[::1]:3300',
    'https://api.example.com',
    'https://127.0.0.1:3300',
  ]) {
    assert.doesNotThrow(() => createClient({ baseUrl, apiKey: KEY, fetchImpl }), baseUrl);
  }
});

test('rejects non-loopback cleartext, pseudo-loopback names and non-http schemes', () => {
  const fetchImpl = async () => jsonResponse({});
  for (const baseUrl of [
    'http://api.example.com',
    'http://localhost.evil.com',
    'http://127.0.0.1.evil.com',
    'http://notlocalhost',
    'http://localhost.localdomain',
    'ftp://127.0.0.1',
    'file://127.0.0.1',
    'ws://127.0.0.1',
  ]) {
    assert.throws(() => createClient({ baseUrl, apiKey: KEY, fetchImpl }), KaypalSdkError, baseUrl);
  }
});

test('rejects origins with credentials, path, query or fragment and malformed input', () => {
  const fetchImpl = async () => jsonResponse({});
  for (const baseUrl of [
    'http://user:pass@127.0.0.1:3300',
    'http://user@127.0.0.1:3300',
    'http://127.0.0.1:3300/api/v1',
    'http://127.0.0.1:3300/?x=1',
    'http://127.0.0.1:3300/#frag',
    'not a url',
    '',
  ]) {
    assert.throws(() => createClient({ baseUrl, apiKey: KEY, fetchImpl }), KaypalSdkError, baseUrl);
  }
});

test('every request refuses redirects and is sent exactly once (no automatic retry)', async () => {
  const seen = [];
  const failing = (mode) => async (url, init) => {
    seen.push({ url, init });
    if (new URL(url).pathname === '/api/v1/tenant/token') {
      return jsonResponse({ ok: true, contextToken: 'ctx', tokenType: 'bearer', keyId: 'k', usage: {} });
    }
    if (mode === 'network') throw new TypeError('network down');
    if (mode === 'abort') {
      const error = new Error('aborted');
      error.name = 'AbortError';
      throw error;
    }
    return jsonResponse(
      { error: { message: 'x', type: 'permission_error', code: 'invalid_api_key' } },
      mode,
    );
  };

  const cases = [
    { mode: 'network', calls: 2, uncertain: true, status: undefined },
    { mode: 'abort', calls: 2, uncertain: true, status: undefined },
    { mode: 401, calls: 2, uncertain: false, status: 401 },
    { mode: 409, calls: 2, uncertain: true, status: 409 },
    { mode: 429, calls: 2, uncertain: false, status: 429 },
    { mode: 500, calls: 2, uncertain: true, status: 500 },
  ];

  for (const c of cases) {
    seen.length = 0;
    const fetchImpl = failing(c.mode);
    const client = createClient({ apiKey: KEY, fetchImpl });
    await assert.rejects(() => client.chat({ text: 'hi', requestId: 'op' }), (error) => {
      assert.ok(error instanceof KaypalSdkError);
      assert.equal(error.outcomeUncertain, c.uncertain, `uncertain for ${c.mode}`);
      if (c.status === undefined) assert.equal(error.status, undefined);
      else assert.equal(error.status, c.status);
      return true;
    });
    assert.equal(seen.length, c.calls, `exactly one send per step for ${c.mode}`);
    assert.equal(seen[c.calls - 1].init.redirect, 'error');
  }
});

test('a failed token exchange stops before the billable chat POST', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(new URL(url).pathname);
    return jsonResponse(
      { error: { message: 'no key', type: 'invalid_request_error', code: 'invalid_api_key' } },
      401,
    );
  };
  const client = createClient({ apiKey: KEY, fetchImpl });
  await assert.rejects(() => client.chat({ text: 'hi', requestId: 'op' }));
  assert.deepEqual(seen, ['/api/v1/tenant/token']);
});

test('two logical operations never share a Context token', async () => {
  const contexts = [];
  const byToken = [];
  let tokenCounter = 0;
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === '/api/v1/tenant/token') {
      tokenCounter += 1;
      return jsonResponse({
        ok: true,
        contextToken: `ctx-${tokenCounter}`,
        tokenType: 'bearer',
        keyId: 'k',
        usage: {},
      });
    }
    if (path === '/api/v1/chat/completions') {
      contexts.push(init.headers['X-Kaypal-Context']);
      byToken.push(new URL(url).pathname);
      return jsonResponse({
        id: 'chatcmpl-shared',
        object: 'chat.completion',
        created: 1753401600,
        model: 'kaypal-general',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        billing: null,
      });
    }
    throw new Error('unexpected');
  };
  const client = createClient({ apiKey: KEY, fetchImpl });
  await client.chat({ text: 'a', requestId: 'op-a' });
  await client.chat({ text: 'b', requestId: 'op-b' });

  assert.deepEqual(contexts, ['ctx-1', 'ctx-2']);
  assert.equal(new Set(contexts).size, 2);
  assert.equal(tokenCounter, 2, 'each logical operation performs its own token exchange');
});

test('global fetch is accepted as the default transport without being called offline', () => {
  // Construction only; no request is issued, so no network occurs.
  assert.doesNotThrow(() => createClient({ apiKey: KEY }));
});
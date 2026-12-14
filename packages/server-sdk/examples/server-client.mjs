// Example for @kaypal/server-sdk.
//
// Default (no flags) runs fully OFFLINE: it injects the local fixtures, uses a
// clearly invalid placeholder key, and never performs network I/O, so it can be
// run and reviewed without any credential.
//
// Live demonstrations are explicit opt-ins:
//   node examples/server-client.mjs --live-models
//   node examples/server-client.mjs --live-chat
// They require the operator to load KAYPAL_API_KEY into their own secured
// server-side terminal. They are optional for the offline walkthrough.
//
// The example never prints the key or the short-lived Context, and it never
// retries a billable POST.

import { randomUUID } from 'node:crypto';
import { createClient, KaypalSdkError } from '@kaypal/server-sdk';
import {
  FAKE_INVALID_API_KEY,
  FAKE_SETTLEMENT_DIAGNOSTIC,
  modelsOnlyFetch,
  refusalFetch,
  settlementReviewFetch,
  successChatFetch,
} from './offline-fixtures.mjs';

const args = new Set(process.argv.slice(2));
const liveModels = args.has('--live-models');
const liveChat = args.has('--live-chat');

function safeLine(label, payload) {
  console.log(`${label}: ${JSON.stringify(payload, null, 2)}`);
}

async function offlineDemo() {
  console.log('mode: offline (injected fixtures; no network; placeholder key is invalid)');
  console.log('live: not run (use --live-models or --live-chat in a secured terminal)');

  const models = modelsOnlyFetch();
  const modelClient = createClient({ apiKey: FAKE_INVALID_API_KEY, fetchImpl: models.fetchImpl });
  const list = await modelClient.listModels();
  safeLine('1.models', {
    requestCount: models.calls.length,
    ids: (list.data || []).map((m) => m.id),
    note: 'Listed ids only prove the server-side allowlist, not provider or billing availability.',
  });

  const success = successChatFetch();
  const successClient = createClient({ apiKey: FAKE_INVALID_API_KEY, fetchImpl: success.fetchImpl });
  const successOutcome = await successClient.chat({
    text: '你好，请用一句话介绍你的能力。',
    requestId: 'offline-logical-op-0001',
  });
  safeLine('2.chat-success', {
    requestCount: success.calls.length,
    requestId: successOutcome.requestId,
    model: successOutcome.result.model,
    message: successOutcome.result.choices?.[0]?.message?.content,
    usage: successOutcome.result.usage,
    settlementNeedsReview: successOutcome.settlementNeedsReview,
  });

  const refusal = refusalFetch();
  const refusalClient = createClient({ apiKey: FAKE_INVALID_API_KEY, fetchImpl: refusal.fetchImpl });
  try {
    await refusalClient.chat({ text: '这个模型应该被拒绝。', requestId: 'offline-logical-op-0002' });
    console.log('3.chat-refusal: unexpected success (fixture should have refused)');
  } catch (error) {
    safeLine('3.chat-refusal', {
      requestCount: refusal.calls.length,
      name: error instanceof KaypalSdkError ? error.name : 'Error',
      status: error.status,
      type: error.type,
      code: error.code,
      requestId: error.requestId,
      outcomeUncertain: error.outcomeUncertain,
      note: 'Explicit refusal; no automatic retry and no automatic replay.',
    });
  }

  const review = settlementReviewFetch();
  const reviewClient = createClient({ apiKey: FAKE_INVALID_API_KEY, fetchImpl: review.fetchImpl });
  const reviewOutcome = await reviewClient.chat({
    text: '请返回一句需要人工核对结算的结果。',
    requestId: 'offline-logical-op-0003',
  });
  const serialized = JSON.stringify(reviewOutcome);
  safeLine('4.chat-settlement-review', {
    requestCount: review.calls.length,
    requestId: reviewOutcome.requestId,
    settlementNeedsReview: reviewOutcome.settlementNeedsReview,
    rawSettlementTextExposed: serialized.includes(FAKE_SETTLEMENT_DIAGNOSTIC),
    note: 'Billing needs reconciliation by requestId; do not replay automatically.',
  });
}

async function liveDemo() {
  const apiKey = process.env.KAYPAL_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Live mode requires KAYPAL_API_KEY loaded into this secured server-side terminal.',
    );
  }
  const baseUrl = process.env.KAYPAL_BASE_URL;
  const client = createClient(baseUrl ? { baseUrl, apiKey } : { apiKey });

  if (liveModels) {
    const list = await client.listModels();
    safeLine('live.models', { ids: (list.data || []).map((m) => m.id) });
  }

  if (liveChat) {
    const requestId = process.env.KAYPAL_REQUEST_ID || randomUUID();
    // Printed before the call so a network-uncertain result can be reconciled.
    safeLine('live.request', { requestId, note: 'Billable provider usage may occur.' });
    const outcome = await client.chat({
      text: '你好，请用一句话介绍你的能力。',
      model: process.env.KAYPAL_MODEL || 'kaypal-general',
      requestId,
    });
    safeLine('live.chat', {
      requestId: outcome.requestId,
      model: outcome.result.model,
      message: outcome.result.choices?.[0]?.message?.content,
      usage: outcome.result.usage,
      settlementNeedsReview: outcome.settlementNeedsReview,
    });
  }
}

async function main() {
  if (liveModels || liveChat) {
    await liveDemo();
    return;
  }
  await offlineDemo();
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error && error.message ? error.message : 'unknown' }));
  process.exitCode = 1;
});
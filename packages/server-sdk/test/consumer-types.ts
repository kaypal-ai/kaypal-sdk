// Independent type-consumption fixture for @kaypal/server-sdk.
// Compiled by `npm run typecheck` (tsc -p test/tsconfig.json) with NO DOM lib
// and no @types/node: it imports only the public package root and must not
// touch package source paths. A second, DOM/platform native-fetch proof lives
// in this round's fresh consumer (not here).

import {
  createClient,
  KaypalSdkError,
  type BillingAdjustment,
  type ChatOutcome,
  type ClientOptions,
  type ModelList,
  type SdkFetch,
  type SdkFetchInit,
  type SdkFetchResponse,
} from '@kaypal/server-sdk';

const mockFetch: SdkFetch = async (url: string, init: SdkFetchInit): Promise<SdkFetchResponse> => {
  void url;
  void init.method;
  void init.redirect;
  void init.body;
  void init.headers;
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string): string | null => (name === 'content-type' ? 'application/json' : null) },
    json: async (): Promise<unknown> => ({ object: 'list', data: [] }),
  };
};

const options: ClientOptions = {
  apiKey: 'x',
  fetchImpl: mockFetch,
  baseUrl: 'http://127.0.0.1:3300',
  timeoutMs: 10000,
};
const client = createClient(options);

async function run(): Promise<void> {
  const models: ModelList = await client.listModels();
  const ids: string[] = models.data.map((m) => m.id);

  const outcome: ChatOutcome = await client.chat({
    text: 'hi',
    requestId: 'op',
    model: 'kaypal-general',
  });
  // Required validated core fields: no optional chaining needed.
  const id: string = outcome.result.id;
  const object: 'chat.completion' = outcome.result.object;
  const model: string = outcome.result.model;
  const content: string = outcome.result.choices[0].message.content;
  const role: 'assistant' = outcome.result.choices[0].message.role;
  const totalTokens: number = outcome.result.usage.total_tokens;
  const needsReview: boolean = outcome.settlementNeedsReview;
  const requestId: string = outcome.requestId;
  const billing = outcome.result.billing;
  if (billing && billing.adjustment) {
    const adjustment: BillingAdjustment = billing.adjustment;
    void adjustment;
  }
  void ids;
  void id;
  void object;
  void model;
  void content;
  void role;
  void totalTokens;
  void needsReview;
  void requestId;

  const error = new KaypalSdkError('x', { status: 401, code: 'invalid_api_key' });
  const status: number | undefined = error.status;
  const uncertain: boolean = error.outcomeUncertain;
  void status;
  void uncertain;
}

void run;

// Negative checks: the compiler must reject these misuses.
// @ts-expect-error requestId is required
void client.chat({ text: 'hi' });
// @ts-expect-error text is required
void client.chat({ requestId: 'op' });
// @ts-expect-error apiKey is required
void createClient({ baseUrl: 'http://127.0.0.1:3300' });
// Type declarations for @kaypal/server-sdk.
// Deliberately self-contained: no DOM lib, no @types/node and no runtime
// dependency is required to consume these types under ESM / NodeNext.

/** Minimal structural response shape used by the injected fetch implementation. */
export interface SdkFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

/**
 * Minimal structural request init passed to the injected fetch implementation.
 *
 * This is intentionally a portable subset of the native `RequestInit`. It omits
 * `signal` (the SDK itself always sets a finite `AbortSignal.timeout(...)` at
 * runtime) so that a normal `createClient({ apiKey, fetchImpl: fetch })` is
 * assignable to `SdkFetch` under the DOM/platform fetch types without caller
 * casts. Do not rely on additional native-only members here.
 */
export interface SdkFetchInit {
  readonly method: 'GET' | 'POST';
  readonly headers: Record<string, string>;
  readonly body?: string;
  readonly redirect: 'error';
}

/**
 * Injected transport. Node 22's global fetch is structurally compatible at
 * runtime. Declaring the shape locally keeps the public types independent of any
 * global/DOM configuration.
 */
export type SdkFetch = (url: string, init: SdkFetchInit) => Promise<SdkFetchResponse>;

/** One accepted model entry as returned by the server (never synthesized here). */
export interface ModelEntry {
  id: string;
  object: 'model';
  created?: number;
  owned_by?: string;
  permission?: [];
  root?: string;
  parent?: string | null;
  metadata?: { description?: string };
}

export interface ModelList {
  object: 'list';
  data: ModelEntry[];
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

/** A settlement adjustment as reported by the billing result. */
export interface BillingAdjustment {
  type: 'deduction' | 'refund' | 'none';
  amount: number;
  id?: string;
}

/**
 * Normalized billing summary. Only documented, well-typed fields are exposed;
 * the raw settlement diagnostic is never present here.
 */
export interface Billing {
  entropyDeducted?: number;
  entropyPrecharged?: number;
  adjustment?: BillingAdjustment;
  balanceAfter?: number;
  transactionId?: string;
  policyVersion?: string;
}

export interface ChatChoiceMessage {
  role: 'assistant';
  content: string;
}

export interface ChatChoice {
  index: number;
  message: ChatChoiceMessage;
  finish_reason?: string | null;
}

export interface ChatCompletion {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: ChatChoice[];
  usage: TokenUsage;
  billing?: Billing | null;
}

export interface ChatInput {
  /** Non-empty text prompt. */
  text: string;
  /** Model alias; defaults to 'kaypal-general'. */
  model?: string;
  /** Caller-retained id for exactly one logical operation; reuse it on a deliberate retry. */
  requestId: string;
}

export interface ChatOutcome {
  requestId: string;
  result: ChatCompletion;
  /** True when billing is absent/null or the server reported a settlement error. */
  settlementNeedsReview: boolean;
}

export interface ClientOptions {
  /** Bare origin; defaults to 'http://127.0.0.1:3300'. Non-loopback requires HTTPS. */
  baseUrl?: string;
  /** Long-lived tenant key, injected from private server-side configuration. */
  apiKey: string;
  /** Optional injected transport, used for offline tests. Defaults to global fetch. */
  fetchImpl?: SdkFetch;
  /** Finite per-request timeout in milliseconds. Defaults to 60000. */
  timeoutMs?: number;
}

export interface KaypalClient {
  listModels(): Promise<ModelList>;
  chat(input: ChatInput): Promise<ChatOutcome>;
}

/**
 * Safe, enumerable error. Only normalized fields are exposed. Raw response
 * bodies, headers, keys, contexts, prompts, causes and settlement diagnostics
 * are never attached.
 */
export declare class KaypalSdkError extends Error {
  readonly status?: number;
  readonly type?: string;
  readonly code?: string;
  readonly requestId?: string;
  readonly outcomeUncertain: boolean;
  constructor(message: string, details?: {
    status?: number;
    type?: string;
    code?: string;
    requestId?: string;
    outcomeUncertain?: boolean;
  });
}

export declare function createClient(options: ClientOptions): KaypalClient;
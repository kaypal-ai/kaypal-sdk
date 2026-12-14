# Changelog

## Unreleased

## 0.1.1 - server SDK

- Initial public candidate of `@kaypal/server-sdk`.
- `createClient({ baseUrl, apiKey, fetchImpl?, timeoutMs? })`.
- `listModels()` and non-streaming `chat({ text, model?, requestId })`.
- Projects successful responses onto a fixed DTO surface; unknown credential, context,
  raw error, debug, and diagnostic fields are dropped.
- Never retries a billable POST automatically.
- Uses the platform-provided fetch when supplied; Node.js native fetch otherwise.

## 0.1.0 - remote-web example

- Initial public candidate of `@kaypal/remote-web-example`.
- Demonstrates host-injected `window.jiuzhangSdk` calls: `init`, `getContext`,
  `requestCapability`, and local `interop:intent` subscription.
- Includes an explicit offline fixture and a loopback-only static preview server.
- No external fonts, images, CDNs, or runtime dependencies.

# Contributing

## Before you start

- Open an issue for non-trivial changes so the approach can be agreed first.
- Never commit credentials, tenant data, internal hostnames, or private repository paths.
- Keep the public API surface and error vocabulary stable unless the change is explicitly
  a breaking release.

## Development

```bash
npm install
npm test
npm run typecheck
npm run example:sdk
npm run demo:remote-web
```

## Sign-off

Commits must carry a Developer Certificate of Origin sign-off:

```text
Signed-off-by: Your Name <you@example.com>
```

Use `git commit -s`. By signing off you certify that you have the right to submit the
contribution under the project's Apache-2.0 license.

## Pull requests

- Keep changes focused and include tests where behavior changes.
- Do not add runtime dependencies without prior discussion.
- Do not add generated artifacts, tarballs, or `node_modules` to the repository.
- Security-sensitive changes require review by a maintainer before merge.

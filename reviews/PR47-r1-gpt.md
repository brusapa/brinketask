# Review of PR #47 by GPT-6

## Summary

The middleware emits the requested CSP and companion headers, preserves `no-store` on user data and `no-cache` on `/sw.js`, and leaves HSTS to the TLS proxy. The runtime style injection used by Radix dialogs justifies the inline-style allowance. OIDC uses top-level navigation, and the server sends Web Push requests, so neither needs an external CSP source.

The main acceptance gap is in the browser test. It verifies worker activation and server-side push delivery, but a CSP violation inside the worker can still pass unnoticed. The report also omits requirements from its spec coverage table.

## BLOCKING

None.

## IMPORTANT

1. **The E2E cannot detect worker-side CSP violations during startup or push handling.** `dev/testenv/e2e/security-headers.spec.ts:74` installs the violation listener on `document`. At `dev/testenv/e2e/security-headers.spec.ts:240`, the payload assertion reads from the fake push server. A worker that handles a blocked operation internally can still activate, and the fake server can accept the payload without the browser worker processing it. Capture diagnostics from the worker target starting at initialization, then deliver the captured payload to the registered worker using the existing `ServiceWorker.deliverPushMessage` pattern in `dev/testenv/check-web-push.mjs:129`. Assert the resulting notification and zero worker violations before marking the E2E row complete.

2. **The coverage table silently omits referenced requirements.** `tasks/P1-T20-security-headers.REPORT.md:92` compresses SPEC §4 into one row and §6 into the next. For example, neither row accounts for trusted-proxy handling, cross-list isolation, or migration locking. `PROCESS.md:16` requires one row per referenced requirement and explicitly classifies silent omissions as important. Split these rows, cite the existing implementation and tests for unchanged behavior, and give each requirement its own status. This is a report correction and requires no expansion of the middleware.

## MINOR

1. **The response tests do not independently pin the complete policies.** `apps/server/src/http/security-headers.test.ts:40` derives expected headers from the production constant. The separate checks verify selected directives and five of the sixteen disabled permissions. Removing `serial=()` would leave those assertions green. Assert the complete CSP and Permissions-Policy against independent test literals or complete parsed structures, including rejection of duplicate directives.

2. **A failed header assertion can print OIDC callback parameters.** `dev/testenv/e2e/security-headers.spec.ts:114` includes the full response URL in the assertion label. On the callback this includes the generated code and state. These belong to a throwaway IdP, but neither value is needed to diagnose a missing header. Use the request method and `new URL(res.url()).pathname` for the label.

3. **The inline-script negative control has a timing race.** `dev/testenv/e2e/security-headers.spec.ts:297` samples the recorded directive after 100 ms. A delayed violation event can fail the test even when Chromium correctly blocked the script. Resolve the promise from the matching violation event and let the test timeout handle a missing event.

## What I verified

- `git diff origin/main...HEAD` and `git log --oneline origin/main..HEAD` showed the middleware, browser and worker Zod configuration, route and browser tests, proxy examples, report, and focused Conventional Commits.
- A targeted `node --input-type=module` probe against the actual middleware passed all four cases for SPA, worker, API, and auth paths. It checked the cache result, frame denial, and absence of app-set HSTS.
- `rg -n 'deliverPushMessage|dispatch.*push' dev/testenv` located the existing worker-delivery mechanism. Reading the new spec confirmed that its push assertion ends at the fake server.
- `git diff --check origin/main...HEAD` passed. A targeted scan of added lines found no private-key markers, GitHub token patterns, or private home-directory paths.
- `.review-evidence.md` records a passing Nix quality check at `3c8b496`. `git diff --stat 3c8b496..HEAD` showed only the subsequent review document. The task report records passing typecheck, lint, tests, build, flake checks, and Chromium E2E. I did not rerun those aggregate checks, smoke, E2E, or the test pod.

VERDICT: CHANGES_REQUESTED
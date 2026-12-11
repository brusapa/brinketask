# Review round 2 of PR #5 by GPT-6

All round-one blocking and important findings are resolved. I found three minor issues in the changes from `35b1e09` to `ed6eed8`. The PostgreSQL suite passed all 220 tests, and both smoke and browser end-to-end checks passed twice consecutively against Pocket ID v2.19.3. Hosted CI was still pending at the final check.

## New findings

| Severity | Location | Finding and concrete fix |
|---|---|---|
| MINOR | `apps/server/src/http/client-ip.ts:43` | Zone stripping happens before address validation. I confirmed that an IPv4 address followed by `%bad:port`, and an IPv6 address followed by a bare `%`, are both accepted. A malformed forwarded hop can therefore supply a session audit address or let traversal continue past a hop that should end it. Strip the zone only when the complete input passes `isIP(address) === 6`. Add both malformed cases to the resolver tests. |
| MINOR | `apps/server/src/auth/auth.integration.test.ts:591` | The session race test uses a 100 ms delay to order requests and a 300 ms database sleep to make them overlap. A delayed second request can read the already-updated row, allowing the test to pass without exercising the SQL predicate. Hold a database lock, start both requests, wait until both updates are waiting, then release the lock and assert exactly one write. |
| MINOR | `tasks/P0-T3-oidc-login.REPORT.md:245` | The fix table and commit list cite pre-rebase hashes. I checked the first reference with `git merge-base --is-ancestor`; it is outside the reviewed history. Update both sets of references from `git log 35b1e09..HEAD`, or use commit subjects so the evidence survives another rebase. |

## Previous findings and fix brief

Overlapping findings from the two round-one reviews share a row. The numbers match the fix brief.

| Item | Status | Evidence |
|---|---|---|
| 1. Callback open redirect | Resolved | `redirect.ts` checks the normalized pathname and reparses the returned target. Unit tests cover encoded and nested dot segments. The integration test resolves the successful callback’s actual `Location` against the public origin and confirms the origin is preserved. |
| 2. Plain HTTP beyond loopback | Resolved | Configuration loading and discovery use `isSecureOrLoopback`. Discovery checks the issuer and all four requested endpoint fields before caching. Integration tests supply each unsafe endpoint in turn and verify a logged refusal, HTTP 503 on retry, and no login cookie or state row. |
| 3. Database errors exposing login secrets | Resolved | Auth database operations preserve an operation name and error code while discarding query text and parameters. The request and purge handlers use the sanitized summary. Forced database failures exercise the captured logs for state, nonce, PKCE verifier, session token and token hash. |
| 4. Auth routes updating existing sessions | Resolved | `app.ts` mounts session resolution only on API routes. The denied-callback regression starts with an existing session due for a bump, compares its timestamps after the 403, and confirms the single-use login state was consumed. |
| 5. Binding-cookie deletion and unvalidated provider errors | Resolved | The callback validates and consumes bound state before clearing the cookie or handling a provider error. Tests verify that stale and foreign callbacks leave the cookie intact, the current login still succeeds, and an unbound error receives the invalid-state page. |
| 6. Client secret in Nix settings | Resolved | The module and server read the same secret-variable list. Module evaluation rejects inline secrets and accepts file references. The deployment documentation describes this restriction. |
| 7. Malformed group claims | Resolved | Tests cover null, object and mixed-array claims. A malformed ID-token claim yields 403 without a userinfo call. An absent claim triggers userinfo, where malformed group data also yields 403. |
| 8. Concurrent activity bumps | Resolved in production code | The session `UPDATE` includes the full bump-interval cutoff. PostgreSQL rechecks that predicate after a competing update, so the second request cannot rewrite the row within the interval. The test counted one write; its timing limitation is recorded above. |
| 9. IPv6 zones reaching PostgreSQL | Resolved for valid zoned addresses | The resolver strips valid zones from socket and forwarded addresses, and proxy configuration rejects zoned entries. The separate malformed-input regression is recorded above. |
| 10. Journal assertion and unused helper | Both resolved | The NixOS VM log records the completed subtest checking the service journal for the fixture secret. The unused `safeEqual` helper and its test were removed. |
| 11. Pocket ID version and compatibility | Resolved | The image is pinned by tag and digest. `DECISIONS.md` records v2.19.3 for the targeted release. Both smoke runs checked the image version, v2 seeding, and refusal to start with a missing or mismatched version marker. Both Chromium runs completed member login and logout, denied the non-member, and verified the final database counts. |
| 12. Report and evidence | Delivered with minor citation issue | The “Fix round 1” section maps all twelve items to changes and evidence, including the reset, version guard, and repeated smoke and end-to-end results. The stale commit references are identified above. |

## Verification

- `pnpm install --frozen-lockfile` passed. `pnpm -r test` against a separate throwaway Podman PostgreSQL instance passed **220/220**. The instance was removed.
- `nix flake check` passed locally with cached results. A fresh rebuild of the quality check passed typechecking, sandbox lint, all 220 tests and the build. Fresh module-evaluation, formatting and ShellCheck rebuilds also passed.
- Full-checkout `pnpm lint` still reports the previously documented errors in unchanged spike JavaScript. The hosted flake check remained pending.
- `dev/testenv/smoke.sh` passed twice, followed by two successful `dev/testenv/e2e.sh` runs. The browser checks covered session-cookie attributes, member access, logout and non-member denial. Both runs ended with one user and one owned Inbox. `down.sh` removed the shared pod.
- `git diff --check origin/main...HEAD` passed. Targeted searches found no auth-bypass flags, private-key markers or absolute home paths in the reviewed application and test-environment sources. The tracked checkout remained clean.

VERDICT: APPROVE
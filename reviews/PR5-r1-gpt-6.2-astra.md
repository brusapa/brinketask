# Review of PR #5 by GPT-6

## Summary

Changes requested. The Postgres integration suite and two consecutive Pocket ID end-to-end runs passed. The main blocker is an open redirect after successful authentication. The review also found gaps in the loopback HTTP restriction, login-secret logging, and the requirement that a denied callback leave account and session data untouched.

## BLOCKING

- **The callback can redirect outside the application.** `apps/server/src/auth/redirect.ts:28` checks the origin of the parsed URL, then returns its normalized pathname as a fresh redirect target. Dot-segment normalization can leave that pathname beginning with two slashes. Hono copies it into `Location`, where the browser interprets it as a different authority. Reject normalized pathnames beginning with `//` before storing them. Add a regression test that resolves the callback’s actual `Location` against the public origin and asserts that the origin stays unchanged.

## IMPORTANT

- **The HTTP exception extends beyond loopback.** `apps/server/src/auth/oidc.ts:56` enables `allowInsecureRequests` after checking the configured issuer. In the installed library this disables TLS enforcement for the whole configuration. A loopback discovery document can therefore direct the confidential client to a remote HTTP token endpoint, exposing the client secret and authorization grant in transit. Validate the authorization, token, JWKS and userinfo endpoint URLs before caching the configuration. Permit HTTP only for loopback destinations and add a discovery-metadata test covering a remote HTTP endpoint.
- **A failed database write can log the PKCE verifier.** `apps/server/src/auth/login-states.ts:17` passes the verifier, state and nonce as query parameters. The installed Drizzle version includes bound parameters in its query-error message, and `apps/server/src/app.ts:46` logs the raw error. Log an allowlisted operation name and error code for database failures. Add a failure-path test that captures the log and checks that the verifier and nonce are absent.
- **A denied callback can update an existing session.** `apps/server/src/app.ts:76` runs session resolution before group admission on `/auth/callback`. If the browser already has an active session due for an activity bump, the callback updates that row before returning 403. The non-member test starts without a session and misses this write. Remove session resolution from the auth routes, which already read the cookies they need directly. Test denial with an existing session due for a bump and assert its timestamps remain unchanged. Single-use login-state consumption should still occur.

## MINOR

- **An unrelated callback can cancel a pending login.** `apps/server/src/auth/routes.ts:118` clears the browser-binding cookie before verifying that the callback matches a live state. Even though a stale callback cannot delete the newer state row, it can clear the cookie needed to finish that login. Clear the cookie only after successful state consumption, including for a matching provider error. Test that a stale callback followed by the current callback still permits sign-in.
- **Malformed group claims trigger the fallback reserved for absent claims.** `apps/server/src/auth/routes.ts:173` treats a present `null` or object-valued `groups` claim as absent and consults userinfo, contrary to the documented admission rule. Check claim presence separately from parsing. Deny malformed present claims with 403 and test that userinfo is consulted only when the claim is absent.
- **Concurrent requests can exceed the documented session-write frequency.** `apps/server/src/auth/sessions.ts:89` guards the update by comparing the stored timestamp with the new request time. Two requests that read the same old row can both update it if the later timestamp is written second. Put the full bump-interval cutoff in the `UPDATE` predicate and cover concurrent requests that are both initially eligible.

## What I verified

- Inspected `git diff origin/main...HEAD`, the task brief, REPORT, decisions, specification, data model and process. Traced the OIDC and session paths through the installed client and framework code.
- `pnpm install --frozen-lockfile`, `pnpm typecheck` and `pnpm build` passed. `pnpm -r test` passed against throwaway Podman Postgres: **157 tests** across core, server and web. Coverage includes S256 PKCE, browser binding, concurrent state replay, nonce, signature, issuer, audience, token expiry, session rotation, the absolute 30-day cutoff despite activity, logout, CSRF Origin checks and trusted-proxy handling.
- `dev/testenv/e2e.sh` passed **twice consecutively** at the reviewed commit. Each run verified member access, non-member 403, logout, exactly one user and one owned Inbox. Chromium and the callback header confirmed the `__Host-` session cookie was Secure, HttpOnly, SameSite=Lax, scoped to `/`, with no Domain attribute.
- `nix flake check` passed locally using cached results. `gh pr checks 5` still showed hosted CI pending at the last check, so the CI acceptance criterion remains unconfirmed. `pnpm lint` failed on existing spike JavaScript files, consistent with the REPORT.
- `git grep` and inspection found no authentication bypass or newly committed operational credentials or private deployment identifiers. Test fixtures and documentation contain example addresses. `git diff --check origin/main...HEAD` passed. The tracked checkout remained clean, the throwaway database was removed, and the shared test pod was returned to its stopped state.

VERDICT: CHANGES_REQUESTED
### 1. Problems and contradictions

- **Sync, offline and search incompatible [HIGH]:** [DECISIONS.md](../DECISIONS.md#L57-L61) defines an online-only web MVP with a `change_log` in Postgres, while [02-architecture.md](../research/02-architecture.md#L8-L14) and [00-summary.md](../research/00-summary.md#L14) propose PowerSync + client SQLite + FTS5 search from Phase 1. *Why it matters:* without SQLite on the web there is no FTS5, and if you later adopt PowerSync the custom `change_log` is thrown away; bringing in PowerSync now adds logical replication and another service for an online MVP. *Proposal:* drop PowerSync in Phase 0/1, use REST + Postgres FTS (`tsvector`/`pg_trgm`) and evaluate sync when Android starts.
- **HTTP test environment breaks Pocket ID and Web Push [HIGH]:** [PROCESS.md](../PROCESS.md#L25-L28) exposes staging at the test host by opening a port in `nftables`, but [DECISIONS.md](../DECISIONS.md#L18-L36) requires Pocket ID (passkeys/WebAuthn), `Secure` cookies and Service Worker + Web Push. *Why it matters:* outside `localhost`, browsers and WebAuthn block everything without HTTPS (Secure Context); you won't be able to test login or reminders. *Proposal:* put Caddy with TLS (internal CA or internal domain with DNS-01) in front on the test host.
- **Clash of recurrence models [HIGH]:** [02-architecture.md](../research/02-architecture.md#L58-L66) combines the calendar model (`EXDATE`/overrides + 90-day window) with `repeat_from: completion`. *Why it matters:* `repeat_from: completion` cannot be pre-materialized, and the calendar model accumulates overdue instances in a task manager. *Proposal:* adopt the TickTick model in the MVP (one active task whose date advances on completion + an immutable record of completed ones) and compute virtual *read-only* projections only when the Calendar view arrives.
- **Auth, push and NixOS misaligned across docs [MEDIUM]:** [02-architecture.md](../research/02-architecture.md#L72-L79) still recommends Better Auth, treats Web Push as optional and relegates the server scheduler to Phase 2 ([L142](../research/02-architecture.md#L142)), contradicting [DECISIONS.md](../DECISIONS.md#L34-L36) and [L69](../DECISIONS.md#L69). Also, [DECISIONS.md](../DECISIONS.md#L18) mentions WebAuthn origins (it delegates that to Pocket ID) and asks for a native NixOS module ([L17](../DECISIONS.md#L17)), while [02-architecture.md](../research/02-architecture.md#L95) suggests `virtualisation.oci-containers`. *Proposal:* move the Web Push scheduler to Phase 1, fix the WebAuthn mention and run the native Nix package in `services.brinketask` (OCI image separate).
- **Inconsistent and costly multi-agent flow [MEDIUM]:** [PROCESS.md](../PROCESS.md#L13-L17) requires 2 reviewers from different families in every iteration (up to 16 invocations/task) and that Opus arbitrates, even when Opus implements ([MODELS.md](../MODELS.md#L19)), versus 1 reviewer in [MODELS.md](../MODELS.md#L25). *Proposal:* 1 reviewer by default, 2 only for critical changes (auth, permissions, recurrence, migrations, NixOS), and forbid the author model from arbitrating its own PR.
- **Mismatch on i18n, NLP and Storybook [LOW]:** [DECISIONS.md](../DECISIONS.md#L24-L28) requires i18n and multi-language quick-add NLP from day 1, while [01-features.md](../research/01-features.md#L71) and [02-architecture.md](../research/02-architecture.md#L146) postpone them; [03-ui-design.md](../research/03-ui-design.md#L19) places Storybook in Phase 3 but [L46](../research/03-ui-design.md#L46) in the initial flow. *Proposal:* i18n base in Phase 1 (only the `en` catalog), postpone NLP to Phase 2 and skip Storybook in the MVP.

---

### 2. Decisions still to be made

**Blocking for Phase 0/1:**
- **Recurrence and completion semantics [HIGH]:** when completing a recurring task, is an event stored in `task_completions` or a copy in `tasks`? Are subtasks and checklist reset? How does "undo" work? Do `UNTIL`/`COUNT` make it into the MVP?
- **Dates and time zones [HIGH]:** distinguish *all-day* tasks (`DATE` without zone) from date+time, and define whether the latter are **floating** (09:00 local) or **anchored to an IANA zone** (09:00 `Europe/Madrid`), plus where the user's TZ lives (profile vs browser). It conditions *Today* and the scheduler.
- **Subtasks, checklist and ordering [HIGH]:** define whether subtasks are `tasks` with `parent_id` (with their own date/reminder) and store the checklist in its own table (avoid `JSONB` so as not to break future per-field sync); decide whether *fractional indexing* is in the MVP.
- **OIDC sessions and security [HIGH]:** stateful session in Postgres (`HttpOnly; Secure; SameSite=Lax`) vs JWT; TTL and logout (RP-Initiated Logout?); CSRF protection (`Origin` check); when to revalidate the Pocket ID `groups` claim; `TRUST_PROXY` bounded by IP/hops against `X-Forwarded-*` spoofing.
- **Web Push, snooze and secrets [HIGH]:** multi-device `push_subscriptions` table and purge on `410 Gone`; default time for *all-day* reminders; whether *snooze* works from Service Worker buttons (requires an authenticated endpoint in the background) or by opening the app; injecting VAPID keys and `client_secret` in NixOS (`EnvironmentFile`/sops).
- **Smart lists and Inbox [MEDIUM]:** whether *Today* includes overdue (*Overdue*), the exact range of *Next 7 Days*, and whether *Inbox* is a real list (`is_inbox=true`) or `list_id IS NULL`.
- **Nix environment on the test host [MEDIUM]:** confirm whether the test host has Nix + KVM to run `nix flake check` and `nixosTest` against `nixos-26.11`.

**Can wait (Phase 2+):**
- **PAT and MCP for Hermes [MEDIUM]:** it is enough to design the auth middleware to be extensible to `Authorization: Bearer`; token UI and scopes come later.
- **Real offline (HLC and mobile engine) [MEDIUM]:** for the web MVP, optimistic concurrency (`version`/`updated_at`) is enough.
- **Observability, backups and license [LOW]:** in the MVP, JSON logs + `/healthz` (DB + scheduler) suffice; OpenTelemetry, `restic` and license can be deferred.

---

### 3. Main risks and mitigation

- **Over-engineering in Phase 1 [HIGH]:** combining offline preparation, multi-user, i18n, Web Push, OIDC, NixOS 26.11 and double review can delay daily use by months. *Mitigation:* deliver a usable vertical slice in 2 weeks (OIDC + lists/tasks + Today + 1 Web Push) and iterate.
- **Web Push unreliable as the only channel [HIGH]:** a closed browser or mobile battery saving loses or delays notices. *Mitigation:* add in-app notifications, a "Test push" button in settings and a delivery/failure log to measure real reliability before native Android.
- **Premature abstractions (YAGNI) [MEDIUM]:** building `change_log` or RLS without a real consumer usually leads to rewrites. *Mitigation:* fix only the base schema (`UUIDv7`, `owner_id`, `list_id`, `updated_at`, `deleted_at`, `list_members`) and defer the change log.
- **Nix friction with a pnpm monorepo [MEDIUM]:** `pnpmConfigHook` and native deps often fail at the end. *Mitigation:* validate `flake.nix`, the OCI image and a minimal `nixosTest` in Phase 0 before writing the domain.

---

### 4. What I would do differently

- **Freeze `research/` and create a single `SPEC-MVP.md` [HIGH]:** as long as documents asking for Better Auth and PowerSync remain active, agents will introduce contradictory code.
- **REST API with OpenAPI from Zod (`@hono/zod-openapi`) and no `change_log` in the MVP [HIGH]:** gives end-to-end typing, contract tests and a direct base for the future Hermes MCP server without dragging along unused offline logic.
- **A single deployable process in Phase 1 [MEDIUM]:** serve the Vite SPA from Hono and run the reminder scheduler in the same Node process (`SELECT ... FOR UPDATE SKIP LOCKED` every 15–30 s), separable later via a flag. Drastically reduces the complexity of OCI and the NixOS module.
- **Don't share `packages/ui` between web and mobile [MEDIUM]:** build the web with React + Vite + shadcn/ui optimized for keyboard, density and drag&drop; share only `packages/core` (domain, Zod, recurrence, API client).

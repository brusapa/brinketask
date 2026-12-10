# BrinkeTask — Architecture and technical stack (research, 2026-12-10)

> Method note: quick web search; the cited sources are verified at snippet level. Anything marked **(prior knowledge)** was not re-verified today and should be checked in a spike before committing.

## 0. Executive summary (recommendation)

- **Client**: TypeScript monorepo. **Expo/React Native (iOS+Android) + web with React (Vite or Expo web)**, shared domain logic (`core` package). Desktop later with **Tauri 2** wrapping the web app, or an installable PWA.
- **Sync**: **local-first with SQLite on the client + sync engine over Postgres**. Main candidate: **PowerSync** (self-hostable, SQLite on RN/web, write uploads via your own API). Alternative: **Zero 1.0** (very good DX, but web-first; RN less mature). Conservative alternative: REST + own change log with per-field LWW.
- **Backend**: **TypeScript (Node, Hono/Fastify) + Postgres**, shared Zod validation. No full BaaS: control and ease of packaging with Nix.
- **Conflicts**: **per-field** LWW (HLC) for task entities; text CRDT (Yjs/Loro) only if collaborative editing of notes/descriptions is wanted (late phase).
- **Recurrence**: RRULE stored as an RFC 5545 string + `rrule-temporal` (`rrule.js` itself recommends migrating).
- **Reminders**: local notifications scheduled on the device (offline) + server push (FCM/APNs via Expo Push or direct) for multi-device/shared events.
- **Auth**: Better Auth (Lucia deprecated, Auth.js folded into Better Auth).
- **Deployment**: Nix flake → NixOS module / OCI image (`dockerTools`) run with Podman on Debian; Postgres + sync service + API.

## 1. Client

| Option | Pros | Cons | Fit |
|---|---|---|---|
| **Expo + React Native (+ react-native-web / web React)** | One language (TS) across the stack; reuse models, validation, recurrence, sync logic; EAS builds; SDK 55+ runs only on the New Architecture ([Expo docs](https://docs.expo.dev/guides/new-architecture/)); PowerSync/SQLite with RN support | Web and native UI not 100 % identical; drag&drop/complex calendars require work; iOS builds require Mac/EAS | **Recommended** |
| Flutter | Uniform UI on all platforms, performance | Dart ≠ TS backend (no code sharing); web less natural (SEO/accessibility); smaller local-first sync ecosystem | Good 2nd option if identical UI is prioritized |
| Kotlin Multiplatform (+ Compose MP) | Typed shared logic; SQLDelight; PowerSync has a KMP SDK | iOS Compose still young (prior knowledge); web (Wasm) immature; stack differs from backend | Only if the backend were Kotlin |
| Native (Swift + Kotlin + web) | Maximum quality/integration (widgets, Live Activities) | 3 codebases for a solo dev | Ruled out |
| Pure PWA | One codebase; trivial deployment | iOS: limited web push, no widgets, evictable storage, worse alarm reliability | Useful as a web client, **not** as a mobile app |
| **Tauri 2** (desktop) | Small binaries, reuses the web app; Tauri 2.11.x in Jul 2026 ([mayhemcode](https://www.mayhemcode.com/2026/07/build-mobile-and-desktop-apps-from-one.html)) | Different WebViews per OS; Tauri mobile less mature than RN | Desktop in phase 3+ |

UI recommendation: Expo Router + universal styling library (NativeWind or Tamagui); web as an Expo web app or a separate Vite app sharing `core`/`ui-logic` (decision D2).

## 2. Backend

- **TypeScript/Node (Hono or Fastify) + Drizzle ORM + Postgres**: types and Zod schemas shared with the client; AI agents perform better with a single language. More than enough performance for a TickTick clone.
- Go: single binary, ideal for deployment, but you duplicate models/validation. Rust: maximum reliability, lower development speed. Elixir/Phoenix: excellent for realtime/channels, but an extra language and no client code reuse.
- **BaaS**: *Supabase* (Postgres+auth+realtime, self-hostable but heavy: ~10 containers; acquired Triplit in Oct 2025 — [blog](https://supabase.com/blog/triplit-joins-supabase)); *PocketBase* (single SQLite binary, very convenient, but its docs warn it is not yet 1.0/production-critical — [docs](https://pocketbase.io/docs/) — and it doesn't solve offline sync); *Convex* (excellent reactive DX, self-hosting possible but less natural with Nix; vendor lock-in on the data model).
- **Recommendation**: Postgres + own TS API + sync engine (§3). PocketBase only for a throwaway prototype.

## 3. Synchronization (central decision)

### 3.1 Approaches
| Approach | Status / notes | Pros | Cons |
|---|---|---|---|
| **PowerSync** | Syncs Postgres (also Mongo/MySQL/SQL Server) ↔ client SQLite, "Sync Streams", RN/web/Flutter/KMP SDKs ([powersync.com](https://powersync.com/sync-postgres)). Self-hosted service (Open Edition) **(prior knowledge: FSL/source-available license on the service)** | Mature for mobile/RN, real offline, upload queue with your own endpoint → full control of validation and permissions | Sync rules (YAML) to learn; extra service to operate; MongoDB/Postgres logical replication required |
| **Zero (Rocicorp)** | **1.0 stable, Jun 2026** ([InfoQ](https://www.infoq.com/news/2026/06/zero-version-1/)); successor to Replicache, which is in maintenance mode ([replicache.dev](https://replicache.dev/)) | Reactive ZQL-style queries, instant UX, server-side permissions | Partial cache rather than full offline-first; RN/local SQLite support **(verify)**; heavy own server |
| **ElectricSQL (Electric "Next")** | Read-only *shapes* sync Postgres→client; integrates with TanStack DB ([docs](https://tanstack.com/db/latest/docs/collections/electric-collection)) | HTTP/CDN-friendly, simple, plain Postgres | You do the writes yourself (optimistic pattern + API); less all-around "offline-first" |
| **InstantDB** | Reactive backend with relations, self-hostable **(verify)** | Very high DX | Own data model, less control |
| **Triplit** | Absorbed by Supabase (Oct 2025) ([blog](https://supabase.com/blog/triplit-joins-supabase)); uncertain future | — | **Continuity risk: rule out** |
| **CRDT (Automerge / Yjs / Loro)** | Loro compares performance with Automerge/Yjs ([loro.dev](https://loro.dev/docs/performance)) | Automatic merge without a central server; ideal for collaborative text | Metadata overhead/history growth; permissions and relational queries are hard; overkill for task rows |
| **REST + change log + own LWW** | Classic pattern: `changes` table with `seq`, per-device cursor, client outbox, idempotency by `mutation_id` | Zero dependencies, fully understandable/testable, trivial to self-host | Must be built (≈2–4 weeks with tests), deletions/tombstones, snapshot pagination, permission rules on pull |

### 3.2 Recommendation
1. **Structured data (tasks, lists, tags, settings)**: sync engine over Postgres → **PowerSync** (default); documented fallback: own REST+log sync. Run a **3–5 day spike** comparing PowerSync vs a minimal own sync with the real model (task+recurrence+sharing) before fixing.
2. **Long text/collaborative notes** (if wanted): opaque Yjs/Loro field, only in a later phase. Do not use CRDT for the whole model.
3. Abstract behind a `Repository` interface in `core` so the engine can be swapped.

### 3.3 Conflict resolution
- **Per-field LWW** with a hybrid logical clock (HLC) and `device_id` as tiebreaker; avoids losing edits to different fields (title vs date).
- Special rules: **completing** a task wins over editing; **delete = tombstone** (`deleted_at`) with ≥ 90 days retention; moving between lists → LWW of `list_id` + order.
- **Manual ordering**: *fractional indexing* (e.g. LexoRank/`fractional-indexing` keys) instead of integers.
- **Recurring tasks**: model "series" (RRULE + DTSTART + EXDATE) and "exceptions/overrides" per `recurrence_id`; completing an occurrence creates an override or advances `DTSTART` depending on strategy (D7).
- Unreliable device clock → the server stamps `server_ts` and rejects HLC > now + max drift.

## 4. Recurrence (RFC 5545)
- Store `rrule` (text), `dtstart`, `tzid`, `exdates`; work in **IANA zone** ("9:00 Madrid" must hold across DST changes).
- JS library: `rrule` (jkbrzt) **recommends in its README using `rrule-temporal`** for new projects (RFC 5545 + 7529 over the Temporal API, TZ-aware results) ([GitHub](https://github.com/jkbrzt/rrule)). Requires Temporal (polyfill on Hermes/RN **(verify weight/compatibility)**). Alternative: `rrule` v2 with own TZ wrapper, or `ical.js`.
- TickTick also has "repeat from completion date" (not pure RRULE) → model as a `repeat_from: due|completion` field and compute the next one by hand.
- Tests: property-based with edge dates (DST, month end, leap years, `BYSETPOS`), and golden files shared by client/server.
- Materialize occurrences only within a window (e.g. 90 days) on the client; do not persist infinite ones.

## 5. Reminders and notifications
- **Local (primary)**: schedule notifications on the device (`expo-notifications`, [docs](https://docs.expo.dev/versions/latest/sdk/notifications/)) → they work offline. iOS limits ~64 pending local notifications **(prior knowledge)**: schedule only the next N by date order and reschedule on open/in a background task. Android: exact alarms require the `SCHEDULE_EXACT_ALARM`/`USE_EXACT_ALARM` permission and Doze/OEM handling.
- **Server push (secondary)**: for changes made on another device, shared tasks, assignments, and as a "silent push" that triggers re-sync/rescheduling. Options: Expo Push Service (simple, intermediary) or direct FCM + APNs (more control, more work; APNs `.p8` token).
- **Server scheduler**: Postgres-backed queue (`pg-boss` or `graphile-worker`) that computes the next reminder and sends push; idempotent, using the user's time zone. Requires no Redis.
- Web: Web Push (VAPID) optional; reliability on iOS PWA is low.
- Recommendation: **dual channel** (local + push), deduplicating by `reminder_id`.

## 6. Authentication
- **Better Auth** (TS, self-hosted; Lucia deprecated and Auth.js absorbed by Better Auth — [Noorix 2026](https://www.noorix.com.au/blog/self-hosted-nodejs-authentication-comparison-2026/)): email+password, OAuth (Apple/Google mandatory on iOS if there is social login), passkeys, sessions with bearer/JWT plugin for mobile.
- Alternatives: Keycloak/Authentik (heavy SSO), Supabase Auth, Clerk (SaaS).
- Tokens: short access + rotating refresh in SecureStore/Keychain; the sync engine uses a JWT signed by your API.
- App Store requirements: in-app account deletion, Sign in with Apple if other social logins exist.

## 7. Multi-tenancy and sharing permissions
- Model: `user` → `workspace`/`list` with a `membership(list_id, user_id, role)` table, roles `owner|editor|viewer` (+ assigned to task). Start without "organizations"; the list is the sharing unit.
- Permission enforcement: always on the server (upload API) **and** in sync rules (which rows each user downloads). Postgres **RLS** as defense in depth.
- All tables with indexed `owner_id`/`list_id`; UUIDv7 IDs generated on the client (sortable, offline-friendly).
- Revoking access → sync must delete the user's local data (design the "remove from bucket").
- E2E encryption: out of scope (clashes with search and server reminders) unless it is a requirement.

## 8. Search
- **Local first**: SQLite **FTS5** on the client (works offline, no server) → enough for the MVP.
- Server (if shared search/API is needed): Postgres `tsvector` + `pg_trgm`; Meilisearch/Typesense only if outgrown. Avoid Elasticsearch.
- Smart filters (today/upcoming/tags) = local SQL queries, not search.

## 9. Deployment and self-hosting with Nix
- **Monorepo as a flake**: `devShell` (node, pnpm, postgres, process-compose), `packages.api`, `packages.web`, OCI images with `dockerTools.buildLayeredImage` (reproducible) ([nix-oci](https://flake.parts/options/nix-oci.html) as optional help).
- Debian host + Podman: run Nix images with **quadlet/systemd** (or `podman-compose`); if NixOS is available, `services.brinketask` module + `virtualisation.oci-containers` + `services.postgresql`. An own NixOS module allows testing the whole stack with `nixosTest` (VM).
- Pieces: Postgres (with `wal_level=logical` if PowerSync/Electric/Zero), API, sync service, reminder worker, reverse proxy (Caddy/Traefik) with TLS, `pg_dump`/WAL backups → restic.
- Mobile apps: **not practically built in Nix** (Xcode); use **EAS Build** or CI (GitHub Actions with macOS). A reproducible Android environment with `androidenv` in Nix is possible.
- Observability: OpenTelemetry + structured logs; Sentry (self-host or SaaS) for mobile crashes.
- Migrations: Drizzle Kit, applied at startup with a lock, tested in CI against real Postgres.

## 10. Testing strategy
- **Unit** (Vitest): domain, recurrence (property-based with `fast-check`), merge/HLC rules.
- **Deterministic sync simulation**: N fake clients + in-memory server, random operations with partitions/reordering, invariant "all converge". It is the most valuable test of the project.
- **Integration**: API + real Postgres (Testcontainers or Nix Postgres in `checks`), permission tests (role × operation matrix).
- **E2E**: web with Playwright; mobile with Maestro (YAML, simple) or Detox.
- **Devices**: minimal manual matrix for notifications (real iOS, Android with aggressive OEM).
- **CI**: `nix flake check` as the single gate; shared Zod/OpenAPI contracts to avoid drift.
- With AI agents: tests first (TDD), executable specs, PR reviews with a security/permissions checklist.

## 11. Monorepo layout (pnpm workspaces + Turborepo, wrapped in a flake)
```
brinketask/
├─ flake.nix  flake.lock  nix/ (NixOS modules, OCI images, checks)
├─ apps/
│  ├─ mobile/      # Expo (iOS/Android)
│  ├─ web/         # React (Vite) orr Expo web
│  ├─ desktop/     # Tauri (phase 3)
│  ├─ api/         # Hono + Better Auth
│  └─ worker/      # reminders, push, jobs
├─ packages/
│  ├─ core/        # domain model, recurrence, HLC, merge rules (pure TS, no platform deps)
│  ├─ schema/      # Zod + Drizzle + migrations
│  ├─ sync/        # sync engine adapter (Repository interface)
│  ├─ ui/          # universal components
│  └─ config/      # tsconfig, eslint, biome
├─ docs/ (specs, ADRs)   research/
└─ AGENTS.md  # conventions for AI agents
```
Rule: `core` does not import from React/Expo/Node → testable and reusable. ADRs in `docs/adr/` for each decision below.

## 12. Roadmap by phase

**Phase 0 — Spec and design (2–3 weeks)**
Deliverables: PRD with TickTick-MVP scope; data model and ERD; ADRs for decisions D1–D10; permissions scheme; wireframes; **spikes**: (a) PowerSync vs own sync, (b) recurrence with `rrule-temporal` on Hermes, (c) iOS/Android local notifications; flake with devShell and CI.
Exit: approved ADRs, spikes with a verdict, repo with green `nix flake check` and a "hello world" on web+iOS+Android syncing one row.

**Phase 1 — Offline-first MVP (8–12 weeks)**
Deliverables: auth; lists, tasks, subtasks, priority, tags, dates, basic recurrence (daily/weekly/monthly/yearly), local reminders, Today/Upcoming/Inbox views, local FTS5 search, multi-device sync, web + iOS + Android; self-host deployment with Nix; backups.
Exit: 2 weeks of own daily use ("dogfooding") without data loss; green convergence test in CI; works 100 % offline and reconciles after 24 h disconnected; reliable reminder in ≥ 95 % of cases on test devices; backup restore verified.

**Phase 2 — Parity and collaboration (8–10 weeks)**
Deliverables: shared lists with roles and assignment; server push; full recurrence (advanced RRULE, repeat from completion); calendar (month/week view); habits or Pomodoro (optional); attachments; import/export (CSV, iCal, TickTick); sharing notifications.
Exit: permission matrix 100 % covered by tests; revocation deletes local data; closed beta with 5–10 users; sync p95 < 1 s on a normal network.

**Phase 3 — Platforms and polish (6–8 weeks)**
Deliverables: Tauri desktop (or PWA), iOS/Android widgets, shortcuts, Siri/Shortcuts, calendar integration (CalDAV/ICS feed), notes with collaborative editing (Yjs/Loro) if decided, accessibility, i18n (ES/EN).
Exit: publication on App Store / Play (meeting account deletion, Sign in with Apple, privacy); crash-free > 99.5 %.

**Phase 4 — Scale and operation (ongoing)**
Observability, limits/abuse, zero-downtime migrations, security audit, business model or self-host distribution for third parties (docs, published NixOS module).
Exit: runbook, rehearsed restore, automated dependency updates.

## 13. Decisions Bruno must make

1. **Client framework** — Options: (a) Expo/RN + React web; (b) Flutter; (c) KMP; (d) native. **I recommend (a)**: a single language with the backend and more productive agents.
2. **Web: Expo web or a separate Vite app?** — (a) Expo web (maximum reuse, less "web" UI); (b) Vite+React sharing `core`/logic. **I recommend (b)** if the web is to be first-class (keyboard, drag&drop); otherwise (a).
3. **Sync engine** — (a) PowerSync; (b) Zero; (c) ElectricSQL + own writes; (d) own REST+change log; (e) pure CRDT. **I recommend (a), validated with a spike; plan B (d)**. Avoid Triplit and Replicache (maintenance/acquisition).
4. **Backend** — (a) TS/Node (Hono); (b) Go; (c) Rust; (d) Elixir; (e) BaaS. **I recommend (a)** + Postgres.
5. **Managed vs own Postgres, and BaaS** — (a) own Postgres via Nix/Podman; (b) Supabase self-host; (c) PocketBase. **I recommend (a)**.
6. **Conflict resolution** — (a) per-field LWW with HLC; (b) per-row LWW; (c) CRDT. **I recommend (a)**, CRDT only for long notes (decision deferred to phase 3).
7. **Recurrence semantics** — (a) pure RRULE + per-occurrence overrides; (b) TickTick-style "next occurrence" (one row that advances). **I recommend (a) with a `repeat_from` field** to support both; and the `rrule-temporal` library (compatibility spike with Hermes).
8. **Reminders** — (a) local only; (b) server push only; (c) hybrid. **I recommend (c)**; Expo Push to start, direct FCM/APNs if the limit/privacy requires it.
9. **Auth** — (a) Better Auth; (b) Keycloak/Authentik; (c) SaaS (Clerk/Supabase). **I recommend (a)** with passkeys and Apple/Google.
10. **Sharing model** — (a) list as the unit (per-list roles); (b) workspaces/organizations. **I recommend (a)**; add workspaces only if there is demand. Is there collaboration in the MVP or phase 2? I recommend **phase 2**, but the schema (membership, UUIDv7, `list_id`) is designed from phase 0.
11. **Search** — (a) local FTS5; (b) Postgres FTS; (c) Meilisearch/Typesense. **I recommend (a)** now, (b) if needed.
12. **Deployment** — (a) Nix OCI images + Podman/quadlet on Debian; (b) migrate host to NixOS with own module; (c) classic compose. **I recommend (a)** now and writing the NixOS module as a bonus for whoever self-hosts.
13. **Mobile builds** — (a) EAS Build (SaaS); (b) own CI with macOS. **I recommend (a)** at the start.
14. **Desktop** — (a) Tauri 2; (b) installable PWA; (c) none initially. **I recommend (c) in MVP → (a) in phase 3**.
15. **License/model** — open source, self-host for third parties, own SaaS? It conditions the type of hosting. (Verified: PowerSync Service moved to Apache 2.0 on 3 Nov 2026, so it no longer conditions the license.) **I recommend deciding it in phase 0**.

## Sources
- Expo New Architecture: https://docs.expo.dev/guides/new-architecture/ · Expo Notifications: https://docs.expo.dev/versions/latest/sdk/notifications/
- PowerSync: https://powersync.com/sync-postgres
- Zero 1.0 (InfoQ, 8 Jun 2026): https://www.infoq.com/news/2026/06/zero-version-1/
- Replicache in maintenance: https://replicache.dev/
- Electric + TanStack DB: https://tanstack.com/db/latest/docs/collections/electric-collection
- Triplit → Supabase: https://supabase.com/blog/triplit-joins-supabase
- Loro benchmarks: https://loro.dev/docs/performance
- rrule → rrule-temporal: https://github.com/jkbrzt/rrule
- Auth Node 2026: https://www.noorix.com.au/blog/self-hosted-nodejs-authentication-comparison-2026/
- PocketBase docs: https://pocketbase.io/docs/
- Tauri 2.11 (Jul 2026): https://www.mayhemcode.com/2026/07/build-mobile-and-desktop-apps-from-one.html
- nix-oci: https://flake.parts/options/nix-oci.html

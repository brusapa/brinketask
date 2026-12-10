# BrinkeTask — Research summary and decision agenda

Date: 2026-12-10. Details in:
- `01-features.md` — features of TickTick and competitors, by phase
- `02-architecture.md` — stack, sync, recurrence, notifications, roadmap, 15 decisions
- `03-ui-design.md` — how we work on the design together + UX patterns

Reliability: research done by subagents (Sonnet 5.5) from search results; anything marked "(verify)" is not confirmed.
Verified by me: TickTick price and limits (official site), PowerSync now Apache 2.0 (Nov 2026), Zero 1.0 (Jun 2026, with React Native docs), Triplit acquired by Supabase (Oct 2025, still open source).

## Baseline proposal (for discussion, not decided)
- TypeScript monorepo: Expo/React Native (iOS/Android) + React web (Vite) sharing logic.
- Backend: Node (Hono) + Postgres. Auth with Better Auth.
- Local-first: SQLite on the client + sync engine (PowerSync is the favorite; validate with a spike against Zero and a custom sync).
- Conflicts: last write wins per field; soft delete; ordering with fractional indexing.
- Recurrence: RRULE (RFC 5545) + IANA time zone + "repeat from completion" mode.
- Hybrid reminders: local notifications + server push.
- Deployment: Nix flake → OCI images → Podman on Debian.

## Phases
0. Specification and spikes (2–3 wk): PRD, data model, ADRs, wireframes, sync/recurrence/notification prototypes, flake + CI.
1. Offline-first MVP (8–12 wk): lists, tasks, subtasks, tags, priorities, dates, basic recurrence, reminders, Today/7 days/Inbox, search, web+mobile sync, self-host.
2. Parity and collaboration: shared lists, full recurrence, calendar, kanban, habits/Pomodoro, attachments, import from TickTick.
3. Platforms and polish: desktop, widgets, CalDAV, i18n, accessibility, store publishing.
4. Ongoing operation.

## Meeting agenda (what I need us to decide)

### A. Product
1. Who is it for? Only you / family, or a public product (SaaS, self-hostable open source)?
2. Which part of TickTick do you actually use every day? (defines the MVP)
3. What bothers you about TickTick that BrinkeTask should do better? (what makes it different)
4. Collaboration (shared lists) in the MVP or in phase 2?
5. Habits, Pomodoro, notes: in or out?
6. AI features (add with natural language, MCP server so I can manage your tasks)?
7. Languages: Spanish only, or ES+EN from the start?

### B. Technical
8. Platforms and priority: web first, mobile first, or both at once? iOS, Android, or both? (iOS requires an Apple developer account and builds on macOS/EAS)
9. Client stack: Expo/RN + React web (recommended) vs Flutter vs other.
10. Sync engine: run the PowerSync vs Zero vs custom spike before deciding.
11. Hosting: on the agent's dev host with Podman, on another host, or a dedicated NixOS. Public domain? Access from outside the LAN?
12. License: open source (which one?) or private.
13. Import your current TickTick data: yes, from day 1?

### C. Design
14. 3 style reference apps (TickTick as is, Things 3, Linear…?).
15. Density (compact vs airy), light/dark theme, brand color, name/logo.
16. Desktop: browser-only web, or a desktop app (Tauri) later?

## How we'll work on the design (adapted to the web interface on PC)
1. Brief: your answers to block C + a moodboard that I prepare.
2. Tokens (colors, typography, spacing) and light/dark theme.
3. Low-fidelity wireframes of 5–6 key screens (Today, list, task detail, quick add, calendar, settings), in 2–3 variants at most.
4. Clickable prototype at a URL on the internal network; you open it in the browser (and in mobile mode) and comment by element number/variant.
5. High fidelity with real components (shadcn/ui on web, NativeWind on mobile) + Storybook.
6. Every decision is recorded in `ui-decisions.md`.

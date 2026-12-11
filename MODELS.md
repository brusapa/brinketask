# BrinkeTask (TickTick clone) — model allocation (prepared 2026-12-10)

Available on this host:
- Claude (Hermes subscription): Opus 5.5, Sonnet 5.5, Haiku 5.5
- Codex CLI: gpt-6.2-astra, gpt-6.2-sol, gpt-6.1-sol, gpt-6.1-terra, ...
- Antigravity (agy): Gemini 4 Neon/Carbon/Hydrogen (low..xhigh), Opus/Sonnet 5.5

Sources (Dec 2026): morphllm.com/best-ai-model-for-coding (Terminal-Bench 4.0, Frontend Code Arena),
llm-stats.com/best-ai-for-ui-design (Website Arena).
- Opus 5.5 = 65.8% TB4.0 (tied 1st), best for long agentic work.
- GPT-6 Astra = #1 Frontend Code Arena; GPT-6.2 Astra 62.1% TB4.0.
- Agy + Gemini 4 Carbon high = 64.6% TB4.0.
- Sonnet 5.5 = very good on bounded tasks and cheap.

Allocation:
- Specification, architecture, data model, sync/offline: Opus 5.5 (me) + GPT-6.2 Astra cross-review
- Web UI (React/visual design): GPT-6.2 Astra via Codex; alternative Gemini 4 Carbon (agy)
- Mobile app (React Native / Flutter): GPT-6.2 Astra or Opus 5.5; try both on one screen and keep the better one
- Backend (API, DB, auth, recurrences, notifications): Gemini 4 Neon (high/xhigh) via agy as main implementer; Opus 5.5 for design and delicate parts (sync, recurrences)
- Tests, repetitive CRUD, migrations, docs: Gemini 4 Hydrogen / Sonnet 5.5 / GPT-6.2 Sol

Note (added after review): Gemini 4 Neon (18 Nov 2026) = #1 Artificial Analysis Coding Agent Index (58.6),
65.2% Terminal-Bench 4.1, #1 coding on BenchLM, $3/$15 and ~127 tok/s (2.7x Carbon). My first version omitted it
because the sources used did not cover it. Opus 5.5 is still rated better on ambiguous/open-ended design.
- Code review: a different model from the one that wrote the code
- Trivial tasks/lookups: Haiku 5.5

Pending: validate with a real test (same screen with 2-3 models) before fixing the allocation.

## Allocation rule (2026-12-11)
- Default implementer: Gemini 4 Neon (backend, domain, infra, Nix) and GPT-6.2 Astra (web UI).
- Claude Opus: reviewer and design-heavy tasks only. Reason: Claude's quota is shared with Hermes (the orchestrator);
  using it as the main implementer stalled all work when the 5-hour limit was hit.

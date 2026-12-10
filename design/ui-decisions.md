# BrinkeTask — UI Decisions

## 2026-12-10 — Round 1 (6 proposals: Claude, GPT, Gemini × A/B)
- **Chosen as the base: `proposals/gemini-a`** (Gemini 4 Neon, the variant close to TickTick). Bruno: "by far the one I like the most".
- Next step: iterate on gemini-a with the changes Bruno asks for; the others stay as reference for picking specific pieces.

## 2026-12-10 — Iteration 2 (`proposals/gemini-a-v2`, brief: `BRIEF-ITERATION-2.md`)
Requested by Bruno: clear subtask vs checklist distinction, real date picker (monthly calendar), Settings,
create lists/folders, drag tasks onto lists, task context menu (right click). Implemented by Gemini 4 Neon;
checked by Hermes in headless Chromium (context menu, date picker, settings). Approved (see below).

## 2026-12-10 — Iteration 2 approved as the MVP wireframe
- Bruno approves `proposals/gemini-a-v2` as "good enough for now"; it is the reference for implementing the web UI.
- Refinements continue during implementation: the prototype is a reference, not code to port. The real UI is built
  with React + shadcn/ui on semantic design tokens, so visual changes stay cheap.

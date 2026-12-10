# 03 · UI design: solo dev + AI agent workflow (BrinkeTask)

> **Later adjustment (Bruno):** the serious design work will be done from the Hermes web interface on a PC, not via WhatsApp. Main channel: prototype URLs opened in the desktop browser (variants side by side, DevTools in mobile mode for phone views). WhatsApp remains only for quick reviews. Where it says "WhatsApp" below, read "chat".

Date: 2026-12-10. Honesty note: the searches mostly returned official pages and snippets; claims marked *(experience/judgment)* are my own recommendations, not verified against a specific source.

## 1. Options for discussing the UI

| Option | What it's for | Fit with WhatsApp | Verdict |
|---|---|---|---|
| Moodboard of reference apps (TickTick, Things, Todoist, Linear…) | Set the "feel" and density before drawing | Screenshots/collage as an image | Use it once, at the start |
| Low-fi wireframes (grayscale HTML) | Discuss structure without being distracted by color | One PNG screenshot per screen | Essential, quick and cheap |
| Clickable HTML prototype with a URL | Test real interaction (quick add, drag, swipe) from the phone | A link is sent; opens on the user's phone | **Main channel** |
| Figma + AI | Fine visual edits; the Figma MCP server gives design context to code agents ([Figma MCP](https://developers.figma.com/docs/figma-mcp-server/), [help](https://help.figma.com/hc/en-us/articles/32132100833559-Get-started-with-the-Figma-MCP-server)) | Worse: requires an account/opening the app | Optional; not essential for a solo dev *(judgment)* |
| Design tokens | Single source for color/spacing/typography; the W3C DTCG specification already has a stable version (Design Tokens Format Module 2025.10) ([2026 summary](https://adamarant.com/en/blog/design-tokens-vs-css-variables-vs-tailwind-what-each-one-solves)); Tailwind v4 uses CSS variables via `@theme` | Changing a token = re-capture | Yes, from day 1 (JSON → CSS vars/Tailwind) |
| shadcn/ui | Components copied into the repo (own, editable), well known to code models ([ui.shadcn.com](https://ui.shadcn.com/), [components](https://ui.shadcn.com/docs/components)) | — | Base for **web** |
| Tamagui | Universal React/React Native styles + kit with compile-time tokens, compatible with Tailwind ([tamagui.dev](https://tamagui.dev/)) | — | Alternative if you want a single web+mobile codebase |
| NativeWind | Tailwind in React Native. v4 stable (Tailwind 3, supports Expo SDK 57); v5 in RC as of Sept 2026 ([installation](https://www.nativewind.dev/docs/getting-started/installation), [v5 migration](https://www.nativewind.dev/v5/guides/migrate-from-v4)) | — | Base for **mobile**; use stable v4 unless v5 is already GA (verify) |
| Storybook | Isolated catalog of components and states; its stories serve as context for agents ([storybook.js.org](https://storybook.js.org/)); Chromatic adds visual tests ([chromatic.com](https://www.chromatic.com/storybook)) | It is hosted and a component URL is sent | Useful from phase 3, not before |

## 2. Efficient feedback over WhatsApp

- **Annotated screenshots**: the agent generates the screenshot (headless Chromium, mobile viewport 390×844 and desktop 1440×900) and **overlays numbered markers** (red circles 1, 2, 3…) via DOM/JS. The user replies "2: smaller; 3: remove". *(judgment)*
- **A/B/C variants**: maximum 3, differing in ONE dimension only (e.g. list density), in a single image with labels. Valid reply: "B but with A's color".
- **Prototype link** for what can't be seen statically (gestures, animation, dark mode).
- **Voice notes** from the user → transcribe and convert to a numbered change list; the agent confirms before applying.
- **Decision log** (`ui-decisions.md`): each choice with date and screenshot, so debates are not reopened.
- Short cycles: 1 screen or 1 decision per message; avoid sending 10 images.

## 3. Key UX patterns in TickTick-like apps

- **Quick add with natural language**: TickTick documents "Smart Date Parsing and Quick Add" (date, time, recurrence, list, tag, priority from the text) ([TickTick](https://www.ticktick.com/), [2026 comparison](https://goalsandprogress.com/best-prioritization-apps-tools/)). Design: an always-accessible field (global shortcut / FAB), live highlighting of recognized tokens as chips, undo. Implementation: chrono-node-style parser + own rules (es/en). *(judgment)*
- **List sidebar**: Inbox, Today, Next 7 days, lists/folders, tags, smart filters; collapsible on desktop, drawer or tabs on mobile; counters.
- **Swipe gestures**: swipe right = complete, left = date/move/delete; always with a menu alternative (don't depend on the gesture alone). *(judgment)*
- **Drag and drop**: reorder tasks, move between lists, drag to the calendar. WCAG 2.2 requires a **non-dragging alternative** (2.5.7, AA) ([WCAG 2.2](https://www.w3.org/TR/WCAG22/), [explanation](https://dockaccess.org/documentation/wcag-conformance-levels/wcag22aa/)): "move up/down" buttons or a "Move to…" menu.
- **Dark mode**: semantic tokens (`bg-surface`, `text-muted`) with light/dark/system theme, not loose colors; check contrast in both.
- **Accessibility**: touch targets ≥24×24 px as the AA minimum (2.5.8) ([WCAG 2.2](https://www.w3.org/TR/WCAG22/)); on mobile aim for ~44–48 px *(judgment)*; keyboard navigation, visible focus, screen reader labels, don't rely on color alone for priority.
- Others: list/calendar/kanban views, subtasks, empty states, completing with haptic feedback/brief animation, visible offline sync.

## 4. Recommended process (step by step)

1. **Brief (30 min)**: the user defines 3–5 principles (e.g. "fast, dense, minimal") and 3 reference apps. The agent makes a moodboard (screenshots) and summarizes in 5 lines. Approval via WhatsApp.
2. **Tokens + theme**: the agent proposes palette, typography, spacing, radii in JSON (DTCG) → CSS variables/Tailwind, light and dark. A style sheet is shown in a screenshot; choose between A/B/C.
3. **Low-fi wireframes** of 5 core screens (Today, list, task detail, quick add, sidebar/navigation) on mobile and desktop. Feedback with numbered annotations.
4. **Clickable HTML prototype** hosted at a URL (static, with password/token). Test quick add, complete, swipe and drag with fake data. Feedback from the real phone.
5. **High fidelity with real components**: shadcn/ui (web) and NativeWind or Tamagui (mobile); if Tamagui is chosen, a single kit. Set up Storybook with states (empty, loading, error, dark) and publish it.
6. **Accessibility and dark mode review**: WCAG 2.2 AA checklist, axe/Lighthouse tests in the agent flow, screenshots in both themes.
7. **Freeze**: save decisions, tokens and reference screenshots in the repo; visual tests (Chromatic or Playwright screenshots) to detect regressions.
8. **Continuous iteration**: changes requested via WhatsApp → agent applies on a branch → before/after screenshot + preview link → user approves "ok"/"change 2".

Agent tools: headless Chromium for screenshots; different code models to generate variants in parallel (Opus/Sonnet, GPT, Gemini) and compare. Figma only if the user wants to edit visually.

## 5. Limitations
- Prices, NativeWind v5 GA status and the current Storybook version were not verified in detail; confirm before fixing dependencies.
- TickTick feature details are based on its site and reviews, not deep documentation.

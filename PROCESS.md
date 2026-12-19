# BrinkeTask — Working process (agreed 2026-12-10)

Bruno delegates execution. He only steps in for specification doubts, ambiguities or blocking problems.

## Cycle per phase or task
1. **Specify.** Hermes (Opus 5.5) writes the task with measurable acceptance criteria, based on DECISIONS.md and the spec.
   Every brief lists the exact SPEC-MVP.md sections (and approved design items) the task must fully cover.
2. **Implement.** Hermes picks the model according to MODELS.md and the nature of the task, and launches it through its CLI:
   - Claude Code for Opus/Sonnet;
   - Codex for GPT-6.2;
   - agy for Gemini 4.
   Each task is done in its own branch (or worktree).
3. **Verify with facts.** Hermes runs tests, typecheck, lint and build, and tests in a browser. A "it's done" without evidence is not accepted.
4. **Cross-review.** On critical changes (auth, permissions, recurrence, reminders, migrations, NixOS), **two models from families different from the implementer's** review; on the rest one is enough. The author never arbitrates its own code, for example: Gemini Neon implements → Opus 5.5 and GPT-6.2 Astra review.
   They review correctness, security, spec compliance, tests and maintainability. Each finding is classified as blocking, important or minor.
   **Spec coverage (added 2026-12-19 after the T14b audit found UI gaps that code reviews had missed):** every task
   report ends with a coverage table, one row per requirement of the referenced SPEC sections and design items:
   `requirement | where it is implemented | test(s) | status (done / deferred with issue #)`. The reviewer checks the
   table against the spec itself, not only against the diff; a requirement silently missing or deferred without Bruno's
   decision is an **important** finding. Hermes checks the table again before merging.
5. **Loop.** Blocking and important findings go back to the implementer. After each fix, steps 3 and 4 are repeated, until neither reviewer has blocking or important findings.
   - Hermes arbitrates disagreements between reviewers.
   - Limit: 5 iterations. If exceeded, the task is rethought or escalated to Bruno.
6. **Integrate.** Merge to the main branch, documentation update, and a short note to Bruno with what was done and how to test it.

## When to escalate to Bruno
- Ambiguous or contradictory spec; product or UX decisions not covered in DECISIONS.md.
- Changes affecting decisions already made (stack, auth, deployment).
- Stuck review loop.

## Test environment
- On the agent's dev/test host, not on Bruno's production server.
- Podman pod (Postgres + test Pocket ID + app), published only on 127.0.0.1.
- Bruno accesses it via SSH tunnel to `http://localhost:8080`. No ports are opened in nftables. Details in SPEC-MVP.md §7.
- Design prototypes: `python3 -m http.server 8088 --bind 127.0.0.1` in `design/`, reachable through a tunnel on port 8088.

## Repository and branching
- Repository: https://github.com/brusapa/brinketask (public). Never commit secrets, credentials, internal IPs, hostnames, network ranges or personal data.
- All docs, code, comments, commit messages and file names are in English.
- Commits authored as `brusapa-ai <300441892+brusapa-ai@users.noreply.github.com>`. Conventional Commits style.
- CI (GitHub Actions) must be green before merging.
- During the initial implementation `main` is **not protected** and Bruno's approval is not required: each task still lives on its own branch with a pull request (the cross-reviews are posted on the PR), and Hermes merges once the exit criteria are met. Protection of `main` will be revisited later.


## Usage quota limits
- If an implementing or reviewing model hits its usage quota, **wait for the reset**; do not switch to a different model (keeps the model split in MODELS.md intact).
- Hermes notifies Bruno immediately: which model, which task/branch is paused, and the expected reset time.
- Hermes schedules a resume job at the reset time (taken from the error message; if unknown, retry periodically, e.g. every 30 min) and notifies Bruno again when work resumes.
- Work that does not depend on the exhausted model may continue meanwhile (e.g. another task assigned to a different model, or Hermes' own verification).
- If Hermes' own model (the orchestrator) runs out of quota, Hermes cannot notify; work simply stops until the reset. To reduce that risk, heavy work is delegated and mechanical subtasks run on Sonnet.

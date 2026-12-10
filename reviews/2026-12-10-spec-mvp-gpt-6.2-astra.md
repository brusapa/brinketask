The biggest risk is in the phase 1a vertical slice. With the current schema, a restart can duplicate a notice and an action from an old notification can complete the following week. I would resolve both cases before accepting the test with Bruno as valid.

### 1. Violations and contradictions

- **High · DECISIONS.md, "Web Push" and "Sessions" / SPEC-MVP.md §§4, 6, 8.** `/healthz` loses the required DB and scheduler checks. The configurable redirect URI is missing and the independent review is omitted. Restore `/healthz`, document `BRINKETASK_OIDC_REDIRECT_URI` and require two reviewers from different families on critical changes, one on the rest, and arbitration independent of the author.
- **High · DECISIONS.md, "Dates" and "Travel" / DATA-MODEL.md, `tasks`.** For an anchored task only the civil date, time and zone are persisted, although it was agreed to store the instant. Add `due_at timestamptz` for the anchored occurrence and keep civil time and IANA to compute the next one. For floating tasks, keep civil time as the source of truth.
- **High · SPEC-MVP.md §§5.2, 5.4, 5.7 / DATA-MODEL.md, `task_completions`.** Undo modifies a history declared immutable. `prev_state` also does not cover children, checklist or snoozed notices. Record a reversal linked to the completion, restore the affected elements in one transaction and reject Undo after an incompatible edit. In Completed, exclude skips and reversals and show the latest occurrence only once.

### 2. Integrity, indexes and security

- **High · DATA-MODEL.md, `reminder_jobs`, `notification_deliveries`, `push_subscriptions`.** `SKIP LOCKED` protects claiming, but a process can die in `sending` after delivering to a single device. Create unique work per `(job_id, subscription_id)`, with a claim deadline, retry and a stable key to deduplicate in the SW. On 404/410, revoke the subscription while keeping the referenced history.
- **High · SPEC-MVP.md §§5.5–5.6 / DATA-MODEL.md, `notification_action_tokens`.** Two devices can snooze the same notice or act after the task has advanced. Bind the token to the current generation, consume it and apply the action atomically. Invalidate sibling tokens on snooze or complete and return a no-effect result on repeat.
- **High · DATA-MODEL.md, "Organization" and "Integrity rules".** The FKs allow associating a list with someone else's folder or someone else's tag with a task. Create Inbox and `owner` membership in one transaction, validate the owner on both links and move parent and children atomically. Also test soft deletion of a list or parent, cancellation of descendant notices and the 30-day purge order.
- **High · DATA-MODEL.md, `tasks`, `reminders`, `task_completions`.** The reminders `CHECK` depends on another table and two concurrent inserts can exceed the maximum of five. Lock the task when validating inserts and date changes. Use `UNIQUE NULLS NOT DISTINCT` to prevent duplicate all-day completions. Index `reminders(task_id)` and pending jobs by `user_id` to recalculate after a trip.
- **High · DATA-MODEL.md, "Identity and session" / SPEC-MVP.md §4.** `state` is not tied to the initiating browser. Bind it to a transient cookie, consume it only once and limit `redirect_to` to local paths. The sliding session allows keeping access indefinitely after leaving the group. Set an absolute expiry that forces a new login.

### 3. Cases the implementer would have to decide today

- **High · SPEC-MVP.md §5.4 / DATA-MODEL.md, `tasks`.** Specify what `COUNT` consumes, whether `UNTIL` is inclusive and what "> today" means for a task with a time. Proposal: count scheduled positions, including skipped jumps and omitted overdue ones, and compare against the completion instant for tasks with a time. Test January 31 → February 28 → March 31 and fix which time `repeat_from=completion` keeps.
- **High · SPEC-MVP.md §§5.3–5.7.** Fix that "tomorrow" uses the profile's zone and specify its time. For Madrid, test that a nonexistent 02:30 moves to 03:00 and the ambiguous one uses the first instant. Define "one day before" as a civil day or elapsed hours. In Today, first convert the anchored instant to the profile's zone. Determine which device may update that zone.
- **Medium · SPEC-MVP.md §§5.2, 5.4.** When reopening weekly subtasks, their dates and notices may end up overdue. Define whether they shift with the parent. Test the last `COUNT` with open children and both answers to "Complete subtasks too?".

### 4. Acceptance and phases

- **High · SPEC-MVP.md §§8–9.** `accepted` proves provider acceptance, not display. For 1a, require observing the push with the tab closed, a single effective snooze, zero pending jobs of the previous occurrence and two for the next. For 1b, compare expected, accepted, discarded and observed notices separately.
- **Medium · SPEC-MVP.md §§6, 9.** The phase 0 exit only runs the image with Podman. Start the same image with Docker and Podman and check the HTTP response on both, in addition to the native `nixosTest` against 26.11.

### 5. Over-engineering

- **Low · DATA-MODEL.md, `lists`, `tasks`, `reminders` / SPEC-MVP.md §4.** Defer `default_view`, `assignee_id`, `trigger_config` and the optional remote logout with its `id_token_hint`. Keep `list_members`, the trigger discriminator and the already agreed provider interface.

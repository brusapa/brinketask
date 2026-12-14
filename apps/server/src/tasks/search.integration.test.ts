import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  searchResponseSchema,
  type ListDto,
  type SearchResponse,
  type TaskDto,
} from '@brinketask/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { SESSION_COOKIE } from '../auth/cookies.js';
import { createSession } from '../auth/sessions.js';
import { upsertUserOnLogin } from '../auth/users.js';
import { migrationsFolder } from '../config.js';
import { createDb, createSql } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { createLogger } from '../logger.js';
import { instantToDbTimestamp } from './clock.js';

const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const logger = createLogger(process.env.TEST_LOG_LEVEL ?? 'silent');
const PUBLIC_URL = 'http://localhost:8080';

interface TestUser {
  id: string;
  cookie: string;
  inboxId: string;
}

describe.skipIf(!databaseUrl)('search endpoint GET /api/v1/search (integration)', () => {
  const appSql = createSql(databaseUrl ?? '', { max: 8 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 4 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-search-api-'));

  let currentInstant = Temporal.Instant.from('2026-06-01T10:00:00Z');
  const nowInstant = () => currentInstant;
  const nowDate = () => instantToDbTimestamp(currentInstant);

  let app: ReturnType<typeof createApp>;
  let alice: TestUser;
  let bob: TestUser;

  function advanceSeconds(seconds: number): void {
    currentInstant = currentInstant.add({ seconds });
  }

  async function seedUser(subject: string): Promise<TestUser> {
    const { userId } = await db.transaction((tx) =>
      upsertUserOnLogin(
        tx,
        {
          issuer: 'https://idp.example',
          subject,
          email: `${subject}@example.com`,
          displayName: subject,
        },
        { defaultTimeZone: 'Europe/Madrid', now: nowDate() },
      ),
    );
    const { token } = await createSession(db, {
      userId,
      now: nowDate(),
      userAgent: 'vitest',
      ip: '192.0.2.30',
    });
    const [inbox] = await sql<{ id: string }[]>`
      SELECT id FROM lists WHERE owner_id = ${userId} AND kind = 'inbox'
    `;
    return {
      id: userId,
      cookie: `${SESSION_COOKIE}=${token}`,
      inboxId: inbox!.id,
    };
  }

  function apiRequest(
    user: TestUser | null,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (user) headers.cookie = user.cookie;
    if (method !== 'GET' && method !== 'HEAD') {
      headers.origin = PUBLIC_URL;
    }
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return Promise.resolve(app.request(`/api/v1${path}`, init));
  }

  async function createListApi(user: TestUser, name: string): Promise<ListDto> {
    const res = await apiRequest(user, 'POST', '/lists', { name });
    expect(res.status).toBe(201);
    return (await res.json()) as ListDto;
  }

  async function createTaskApi(user: TestUser, body: Record<string, unknown>): Promise<TaskDto> {
    const res = await apiRequest(user, 'POST', '/tasks', body);
    expect(res.status).toBe(201);
    return (await res.json()) as TaskDto;
  }

  async function searchApi(
    user: TestUser,
    params: Record<string, string | number>,
  ): Promise<SearchResponse> {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      qs.set(k, String(v));
    }
    const res = await apiRequest(user, 'GET', `/search?${qs.toString()}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const json: unknown = await res.json();
    return searchResponseSchema.parse(json);
  }

  beforeAll(async () => {
    await runMigrations(databaseUrl ?? '', migrationsFolder, logger);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
    await appSql.end({ timeout: 5 });
    rmSync(staticDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T10:00:00Z');
    await sql`TRUNCATE users, sessions, oidc_login_states, folders, lists, list_members, tags, task_tags, tasks, checklist_items, task_completions, reminders, reminder_jobs, push_subscriptions, notification_deliveries, notification_action_tokens CASCADE`;
    app = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      publicUrl: PUBLIC_URL,
      auth: {
        db,
        oidc: undefined,
        defaultTimeZone: 'Europe/Madrid',
        clientIp: () => '192.0.2.30',
        now: nowDate,
      },
      nowInstant,
    });
    alice = await seedUser('alice');
    bob = await seedUser('bob');
  });

  it('matches title (exact, prefix, trigram substring), description, checklist, open and completed tasks, with list, dates, and parent refs', async () => {
    const workList = await createListApi(alice, 'Work');

    const titleExact = await createTaskApi(alice, {
      listId: workList.id,
      title: 'Invoice',
      dateKind: 'allday',
      dueDate: '2026-06-10',
    });
    advanceSeconds(10);

    const titlePrefix = await createTaskApi(alice, {
      listId: workList.id,
      title: 'Invoice follow-up',
      dateKind: 'datetime',
      dueDate: '2026-06-11',
      dueTime: '09:30:00',
      timeZone: 'Europe/Madrid',
    });
    advanceSeconds(10);

    const titleContains = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Prepare quarterly invoice review',
    });
    advanceSeconds(10);

    const descMatch = await createTaskApi(alice, {
      listId: workList.id,
      title: 'Accounting chores',
      description: 'Attach the signed invoice PDF before Friday',
    });
    advanceSeconds(10);

    const checklistMatch = await createTaskApi(alice, {
      listId: workList.id,
      title: 'Month-end close',
      checklist: [{ text: 'Download supplier invoice' }],
    });
    advanceSeconds(10);

    // Completed task must also be returned by search.
    const completedParent = await createTaskApi(alice, {
      listId: workList.id,
      title: 'Archive invoice archive',
    });
    advanceSeconds(10);
    const subtaskMatch = await createTaskApi(alice, {
      parentId: completedParent.id,
      title: 'Verify invoice receipt',
      dateKind: 'allday',
      dueDate: '2026-06-12',
    });
    advanceSeconds(10);
    const completeRes = await apiRequest(alice, 'POST', `/tasks/${completedParent.id}/complete`, {
      version: completedParent.version,
    });
    expect(completeRes.status).toBe(200);

    // Unrelated task must not appear.
    await createTaskApi(alice, {
      listId: workList.id,
      title: 'Water the plants',
      description: 'Backyard garden',
      checklist: [{ text: 'Check hose' }],
    });

    const result = await searchApi(alice, { q: 'invoice' });
    expect(result.nextCursor).toBeNull();
    expect(result.items.map((item) => item.id)).toEqual([
      titleExact.id,
      titlePrefix.id,
      // Remaining FTS title matches have weight A (same or higher rank than description weight B),
      // ordered by fts_rank DESC, updated_at DESC, id DESC.
      completedParent.id,
      subtaskMatch.id,
      titleContains.id,
      descMatch.id,
      checklistMatch.id,
    ]);

    const exactItem = result.items[0]!;
    expect(exactItem.list).toEqual({ id: workList.id, name: 'Work' });
    expect(exactItem.dateKind).toBe('allday');
    expect(exactItem.dueDate).toBe('2026-06-10');
    expect(exactItem.parent).toBeNull();

    const prefixItem = result.items[1]!;
    expect(prefixItem.dateKind).toBe('datetime');
    expect(prefixItem.dueDate).toBe('2026-06-11');
    expect(prefixItem.dueTime).toBe('09:30:00');
    expect(prefixItem.timeZone).toBe('Europe/Madrid');
    expect(prefixItem.dueAt).toBe('2026-06-11T07:30:00Z');

    const completedItem = result.items.find((item) => item.id === completedParent.id)!;
    expect(completedItem.status).toBe('completed');
    expect(completedItem.completedAt).not.toBeNull();

    const subItem = result.items.find((item) => item.id === subtaskMatch.id)!;
    expect(subItem.parent).toEqual({ id: completedParent.id, title: 'Archive invoice archive' });
    expect(subItem.list).toEqual({ id: workList.id, name: 'Work' });
    expect(subItem.dueDate).toBe('2026-06-12');

    // Trigram substring match in title (not a whole FTS lexeme): "quart" matches "quarterly".
    const trigramResult = await searchApi(alice, { q: 'quart' });
    expect(trigramResult.items.map((item) => item.id)).toEqual([titleContains.id]);

    // Checklist-only match (substring) returns the owning task.
    const checklistSub = await searchApi(alice, { q: 'suppl' });
    expect(checklistSub.items.map((item) => item.id)).toEqual([checklistMatch.id]);
    expect(checklistSub.items[0]?.checklist.map((c) => c.text)).toEqual([
      'Download supplier invoice',
    ]);
  });

  it('handles accents and case predictably under the simple text search configuration', async () => {
    const accented = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Café con leche',
      description: 'Buy beans at local roaster',
    });
    const plain = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Visit cafe downtown',
    });
    const checklistAccented = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Morning list',
      checklist: [{ text: 'Grind CAFÉ beans' }],
    });

    // Case-insensitive with matching accent: CAFÉ / café matches Café and CAFÉ, not unaccented cafe.
    const upperAccented = await searchApi(alice, { q: 'CAFÉ' });
    expect(upperAccented.items.map((i) => i.id)).toEqual([accented.id, checklistAccented.id]);

    const lowerAccented = await searchApi(alice, { q: 'café' });
    expect(lowerAccented.items.map((i) => i.id)).toEqual([accented.id, checklistAccented.id]);

    // Accent-preserving: unaccented "cafe" matches "cafe" (case-insensitively), not "café".
    const plainUpper = await searchApi(alice, { q: 'CAFE' });
    expect(plainUpper.items.map((i) => i.id)).toEqual([plain.id]);
  });

  it('escapes %, _, \\ and safely handles single/double quotes in q', async () => {
    const pctTask = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Save 100% today',
    });
    const pctNoise = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Save 1000 today',
    });
    const underscoreTask = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Verify flag a_b',
    });
    const underscoreNoise = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Verify flag axb',
    });
    const backslashTask = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Backup C:\\work\\docs',
    });
    const backslashNoise = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Backup C:workdocs',
    });
    const quoteTask = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: `Call O'Brien about "alpha release"`,
      checklist: [{ text: `Check 50% off_item \\ note` }],
    });
    const checklistPctNoise = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Noise checklist task',
      checklist: [{ text: 'Check 5000 offXitem note' }],
    });

    // % is literal, never a wildcard matching 1000.
    const pctRes = await searchApi(alice, { q: '100%' });
    expect(pctRes.items.map((i) => i.id)).toEqual([pctTask.id]);
    expect(pctRes.items.map((i) => i.id)).not.toContain(pctNoise.id);

    // % and _ escaping in checklist ILIKE (no FTS involved): 50% must not match 5000; off_item must not match offXitem.
    const checklistPct = await searchApi(alice, { q: '50%' });
    expect(checklistPct.items.map((i) => i.id)).toEqual([quoteTask.id]);
    expect(checklistPct.items.map((i) => i.id)).not.toContain(checklistPctNoise.id);

    const checklistUnder = await searchApi(alice, { q: 'off_item' });
    expect(checklistUnder.items.map((i) => i.id)).toEqual([quoteTask.id]);
    expect(checklistUnder.items.map((i) => i.id)).not.toContain(checklistPctNoise.id);

    // Standalone % matches only tasks containing a literal %.
    const lonePct = await searchApi(alice, { q: '%' });
    expect(new Set(lonePct.items.map((i) => i.id))).toEqual(new Set([pctTask.id, quoteTask.id]));

    // _ is literal, never a single-character wildcard matching axb.
    const underRes = await searchApi(alice, { q: 'a_b' });
    expect(underRes.items.map((i) => i.id)).toEqual([underscoreTask.id]);
    expect(underRes.items.map((i) => i.id)).not.toContain(underscoreNoise.id);

    // Standalone _ matches only tasks with a literal _.
    const loneUnder = await searchApi(alice, { q: '_' });
    expect(new Set(loneUnder.items.map((i) => i.id))).toEqual(
      new Set([underscoreTask.id, quoteTask.id]),
    );

    // \ is literal in title and checklist.
    const bsRes = await searchApi(alice, { q: 'C:\\work' });
    expect(bsRes.items.map((i) => i.id)).toEqual([backslashTask.id]);
    expect(bsRes.items.map((i) => i.id)).not.toContain(backslashNoise.id);

    const loneBs = await searchApi(alice, { q: '\\' });
    expect(new Set(loneBs.items.map((i) => i.id))).toEqual(
      new Set([backslashTask.id, quoteTask.id]),
    );

    // Single quotes and double quotes (including unmatched quote) never fail or inject SQL.
    const sqRes = await searchApi(alice, { q: `O'Brien` });
    expect(sqRes.items.map((i) => i.id)).toEqual([quoteTask.id]);

    const dqPhrase = await searchApi(alice, { q: `"alpha release"` });
    expect(dqPhrase.items.map((i) => i.id)).toEqual([quoteTask.id]);

    const unmatchedQuote = await searchApi(alice, { q: `"alpha` });
    expect(unmatchedQuote.items.map((i) => i.id)).toEqual([quoteTask.id]);
  });

  it('enforces strict two-user isolation across title, description, and checklist matches', async () => {
    const aliceList = await createListApi(alice, 'Alice Secret');
    await createTaskApi(alice, {
      listId: aliceList.id,
      title: 'Confidential zephyr plan',
    });
    await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Notes',
      description: 'Hidden zephyr details for Alice',
    });
    await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Errands',
      checklist: [{ text: 'Pick up zephyr keycard' }],
    });

    const bobTask = await createTaskApi(bob, {
      listId: bob.inboxId,
      title: 'Bob zephyr item',
    });

    const bobResult = await searchApi(bob, { q: 'zephyr' });
    expect(bobResult.items.map((i) => i.id)).toEqual([bobTask.id]);

    const aliceResult = await searchApi(alice, { q: 'zephyr' });
    expect(aliceResult.items).toHaveLength(3);
    expect(aliceResult.items.map((i) => i.id)).not.toContain(bobTask.id);

    // Checklist-only secret belonging to Alice must yield 0 hits for Bob.
    await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Private checklist container',
      checklist: [{ text: 'UniqueVaultToken99' }],
    });
    const bobChecklistProbe = await searchApi(bob, { q: 'UniqueVaultToken99' });
    expect(bobChecklistProbe.items).toEqual([]);
  });

  it('excludes soft-deleted tasks, soft-deleted checklists, and tasks in soft-deleted lists', async () => {
    const tempList = await createListApi(alice, 'Temporary');
    const kept = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Keep comet visible',
    });
    const deletedTask = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Deleted comet task',
    });
    const inDeletedList = await createTaskApi(alice, {
      listId: tempList.id,
      title: 'List-deleted comet task',
    });
    const checklistHolder = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Container task',
      checklist: [{ text: 'Comet checklist item' }],
    });

    const delTaskRes = await apiRequest(alice, 'DELETE', `/tasks/${deletedTask.id}`);
    expect(delTaskRes.status).toBe(200);

    const delListRes = await apiRequest(alice, 'DELETE', `/lists/${tempList.id}`);
    expect(delListRes.status).toBe(200);

    const itemId = checklistHolder.checklist[0]!.id;
    const delItemRes = await apiRequest(
      alice,
      'DELETE',
      `/tasks/${checklistHolder.id}/checklist/${itemId}`,
    );
    expect(delItemRes.status).toBe(200);

    // Also test a soft-deleted list whose task row was NOT yet soft-deleted (defense in depth).
    const orphanList = await createListApi(alice, 'OrphanList');
    const orphanTask = await createTaskApi(alice, {
      listId: orphanList.id,
      title: 'Orphan comet task',
    });
    await sql`UPDATE lists SET deleted_at = NOW() WHERE id = ${orphanList.id}`;

    const res = await searchApi(alice, { q: 'comet' });
    expect(res.items.map((i) => i.id)).toEqual([kept.id]);
    expect(res.items.map((i) => i.id)).not.toContain(deletedTask.id);
    expect(res.items.map((i) => i.id)).not.toContain(inDeletedList.id);
    expect(res.items.map((i) => i.id)).not.toContain(checklistHolder.id);
    expect(res.items.map((i) => i.id)).not.toContain(orphanTask.id);
  });

  it('paginates deterministically with a keyset cursor across pages without duplicates or gaps under concurrent inserts', async () => {
    const created: TaskDto[] = [];
    for (let i = 1; i <= 5; i += 1) {
      advanceSeconds(10);
      created.push(
        await createTaskApi(alice, {
          listId: alice.inboxId,
          title: `Orbit report ${i}`,
        }),
      );
    }

    // Place two tasks inside the exact same millisecond (100us apart) to verify microsecond cursor fidelity,
    // and two more tasks at the exact same microsecond to verify deterministic `id DESC` tie-breaking.
    await sql`
      UPDATE tasks SET updated_at = '2026-06-01T10:05:00.123400Z'::timestamptz WHERE id = ${created[1]!.id}
    `;
    await sql`
      UPDATE tasks SET updated_at = '2026-06-01T10:05:00.123500Z'::timestamptz WHERE id = ${created[2]!.id}
    `;
    await sql`
      UPDATE tasks SET updated_at = '2026-06-01T10:04:00.000000Z'::timestamptz WHERE id IN (${created[3]!.id}, ${created[4]!.id})
    `;

    const fullBefore = await searchApi(alice, { q: 'orbit', limit: 20 });
    expect(fullBefore.items).toHaveLength(5);
    const expectedIds = fullBefore.items.map((i) => i.id);
    // For the two tasks sharing the exact same updated_at/tier/fts_rank, the larger UUID sorts first (`id DESC`).
    const tiedOrder = [created[3]!.id, created[4]!.id].sort().reverse();
    expect(expectedIds.indexOf(tiedOrder[0]!)).toBeLessThan(expectedIds.indexOf(tiedOrder[1]!));

    // Page 1 (limit 2)
    const page1 = await searchApi(alice, { q: 'orbit', limit: 2 });
    expect(page1.items.map((i) => i.id)).toEqual(expectedIds.slice(0, 2));
    expect(page1.nextCursor).not.toBeNull();

    // Concurrent insert sorting BEFORE page 1 (exact title match + newer updated_at)
    advanceSeconds(60);
    const concurrentInsert = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Orbit',
    });

    // Page 2 using cursor from page 1: must NOT duplicate item 2 or leak the concurrent insert
    const page2 = await searchApi(alice, {
      q: 'orbit',
      limit: 2,
      cursor: page1.nextCursor!,
    });
    expect(page2.items.map((i) => i.id)).toEqual(expectedIds.slice(2, 4));
    expect(page2.items.map((i) => i.id)).not.toContain(concurrentInsert.id);
    expect(page2.nextCursor).not.toBeNull();

    // Page 3 (final 1 item)
    const page3 = await searchApi(alice, {
      q: 'orbit',
      limit: 2,
      cursor: page2.nextCursor!,
    });
    expect(page3.items.map((i) => i.id)).toEqual(expectedIds.slice(4, 5));
    expect(page3.nextCursor).toBeNull();

    // Concatenation of all pages has zero duplicates and zero gaps.
    const combined = [
      ...page1.items.map((i) => i.id),
      ...page2.items.map((i) => i.id),
      ...page3.items.map((i) => i.id),
    ];
    expect(combined).toEqual(expectedIds);
    expect(new Set(combined).size).toBe(5);
  });

  it('returns 401 when unauthenticated and 400 with stable error codes on invalid query params', async () => {
    const unauth = await apiRequest(null, 'GET', '/search?q=test');
    expect(unauth.status).toBe(401);
    expect(await unauth.json()).toEqual({ error: 'unauthenticated' });

    const missingQ = await apiRequest(alice, 'GET', '/search');
    expect(missingQ.status).toBe(400);
    expect(await missingQ.json()).toEqual({ error: 'empty_query' });

    const emptyQ = await apiRequest(alice, 'GET', '/search?q=');
    expect(emptyQ.status).toBe(400);
    expect(await emptyQ.json()).toEqual({ error: 'empty_query' });

    const blankQ = await apiRequest(alice, 'GET', '/search?q=%20%20%09');
    expect(blankQ.status).toBe(400);
    expect(await blankQ.json()).toEqual({ error: 'empty_query' });

    const tooLong = await apiRequest(alice, 'GET', `/search?q=${'a'.repeat(201)}`);
    expect(tooLong.status).toBe(400);
    expect(await tooLong.json()).toEqual({ error: 'query_too_long' });

    // Exactly 200 trimmed chars (with surrounding spaces) succeeds.
    const maxOk = await apiRequest(alice, 'GET', `/search?q=%20${'a'.repeat(200)}%20`);
    expect(maxOk.status).toBe(200);

    const nulByte = await apiRequest(alice, 'GET', '/search?q=foo%00bar');
    expect(nulByte.status).toBe(400);
    expect(await nulByte.json()).toEqual({ error: 'invalid_query' });

    for (const badLimit of ['', '0', '51', '-1', 'abc', '1.5', '+5', '1e2']) {
      const res = await apiRequest(
        alice,
        'GET',
        `/search?q=test&limit=${encodeURIComponent(badLimit)}`,
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_limit' });
    }

    const unknownField = await apiRequest(alice, 'GET', '/search?q=test&limti=1');
    expect(unknownField.status).toBe(400);
    expect(await unknownField.json()).toEqual({ error: 'unknown_field' });

    const repeatedQ = await apiRequest(alice, 'GET', '/search?q=one&q=two');
    expect(repeatedQ.status).toBe(400);
    expect(await repeatedQ.json()).toEqual({ error: 'invalid_query' });

    const repeatedLimit = await apiRequest(alice, 'GET', '/search?q=test&limit=10&limit=20');
    expect(repeatedLimit.status).toBe(400);
    expect(await repeatedLimit.json()).toEqual({ error: 'invalid_limit' });

    const repeatedCursor = await apiRequest(alice, 'GET', '/search?q=test&cursor=a&cursor=b');
    expect(repeatedCursor.status).toBe(400);
    expect(await repeatedCursor.json()).toEqual({ error: 'invalid_cursor' });

    const badCursors = [
      '',
      'not-valid-base64!',
      Buffer.from('not-json', 'utf8').toString('base64url'),
      Buffer.from(JSON.stringify({ v: 2 }), 'utf8').toString('base64url'),
      Buffer.from(
        JSON.stringify({
          v: 1,
          tier: 0,
          r: 0,
          u: '2026-06-01T10:00:00.000000Z',
          id: 'not-a-uuid',
        }),
        'utf8',
      ).toString('base64url'),
      Buffer.from(
        JSON.stringify({
          v: 1,
          tier: 0,
          r: 0,
          u: '2026-06-01T10:00:00.000000Z',
          id: '01950000-0000-7000-8000-000000000001',
          extra: 1,
        }),
        'utf8',
      ).toString('base64url'),
    ];
    for (const badCursor of badCursors) {
      const res = await apiRequest(
        alice,
        'GET',
        `/search?q=test&cursor=${encodeURIComponent(badCursor)}`,
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_cursor' });
    }
  });
});

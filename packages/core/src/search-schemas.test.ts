import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  MAX_SEARCH_QUERY_LENGTH,
  searchQueryInputSchema,
  searchResponseSchema,
} from './search-schemas.js';

function firstIssueMessage(result: {
  readonly success: boolean;
  readonly error?: { readonly issues: readonly { readonly message: string }[] };
}): string | undefined {
  return result.success ? undefined : result.error?.issues[0]?.message;
}

describe('searchQueryInputSchema', () => {
  it('trims q, defaults limit to 20, and accepts optional cursor', () => {
    const parsed = searchQueryInputSchema.parse({ q: '  quarterly invoice  ' });
    expect(parsed).toEqual({
      q: 'quarterly invoice',
      limit: DEFAULT_SEARCH_LIMIT,
    });

    const withAll = searchQueryInputSchema.parse({
      q: 'a'.repeat(MAX_SEARCH_QUERY_LENGTH),
      limit: MAX_SEARCH_LIMIT,
      cursor: 'eyJ2IjoxfQ',
    });
    expect(withAll.q).toHaveLength(MAX_SEARCH_QUERY_LENGTH);
    expect(withAll.limit).toBe(MAX_SEARCH_LIMIT);
    expect(withAll.cursor).toBe('eyJ2IjoxfQ');

    // Leading/trailing whitespace is trimmed before the 200-char limit check.
    const padded = searchQueryInputSchema.parse({
      q: `   ${'b'.repeat(MAX_SEARCH_QUERY_LENGTH)}   `,
    });
    expect(padded.q).toBe('b'.repeat(MAX_SEARCH_QUERY_LENGTH));
  });

  it('rejects empty, whitespace-only, over-long, NUL-containing, or non-string q', () => {
    expect(firstIssueMessage(searchQueryInputSchema.safeParse({ q: '' }))).toBe('empty_query');
    expect(firstIssueMessage(searchQueryInputSchema.safeParse({ q: '   \t\n  ' }))).toBe(
      'empty_query',
    );
    expect(
      firstIssueMessage(
        searchQueryInputSchema.safeParse({ q: 'x'.repeat(MAX_SEARCH_QUERY_LENGTH + 1) }),
      ),
    ).toBe('query_too_long');
    expect(firstIssueMessage(searchQueryInputSchema.safeParse({ q: 'foo\0bar' }))).toBe(
      'invalid_query',
    );
    expect(firstIssueMessage(searchQueryInputSchema.safeParse({ q: 42 }))).toBe('invalid_query');
  });

  it('rejects out-of-range limits, empty cursors, and unknown keys', () => {
    expect(firstIssueMessage(searchQueryInputSchema.safeParse({ q: 'ok', limit: 0 }))).toBe(
      'invalid_limit',
    );
    expect(firstIssueMessage(searchQueryInputSchema.safeParse({ q: 'ok', limit: 51 }))).toBe(
      'invalid_limit',
    );
    expect(firstIssueMessage(searchQueryInputSchema.safeParse({ q: 'ok', limit: 1.5 }))).toBe(
      'invalid_limit',
    );
    expect(firstIssueMessage(searchQueryInputSchema.safeParse({ q: 'ok', cursor: '' }))).toBe(
      'invalid_cursor',
    );
    expect(firstIssueMessage(searchQueryInputSchema.safeParse({ q: 'ok', extra: 'nope' }))).toBe(
      'unknown_field',
    );
  });
});

describe('searchResponseSchema', () => {
  const baseTask = {
    id: '01950000-0000-7000-8000-000000000001',
    listId: '01950000-0000-7000-8000-000000000010',
    parentId: null,
    createdBy: '01950000-0000-7000-8000-000000000099',
    title: 'Pay invoice',
    description: 'April invoice',
    priority: 3 as const,
    status: 'open' as const,
    completedAt: null,
    completedBy: null,
    sortKey: 'a0',
    dateKind: 'allday' as const,
    dueDate: '2026-06-15',
    dueTime: null,
    timeZone: null,
    dueAt: null,
    rrule: null,
    repeatFrom: null,
    seriesStart: null,
    occurrenceCount: 0,
    version: 1,
    createdAt: '2026-06-01T10:00:00Z',
    updatedAt: '2026-06-01T10:00:00Z',
    checklist: [],
    reminders: [],
    tagIds: [],
    subtasks: [],
    parent: null,
    list: {
      id: '01950000-0000-7000-8000-000000000010',
      name: 'Work',
    },
  };

  it('validates top-level and subtask results with list and parent refs', () => {
    const subtask = {
      ...baseTask,
      id: '01950000-0000-7000-8000-000000000002',
      parentId: baseTask.id,
      parent: { id: baseTask.id, title: baseTask.title },
    };
    const parsed = searchResponseSchema.parse({
      items: [baseTask, subtask],
      nextCursor: 'cursor-token',
    });
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items[0]?.list).toEqual({ id: baseTask.listId, name: 'Work' });
    expect(parsed.items[1]?.parent).toEqual({ id: baseTask.id, title: baseTask.title });
    expect(parsed.nextCursor).toBe('cursor-token');
  });

  it('rejects unknown fields strictly', () => {
    expect(
      firstIssueMessage(
        searchResponseSchema.safeParse({
          items: [{ ...baseTask, extra: true }],
          nextCursor: null,
        }),
      ),
    ).toBe('unknown_field');
    expect(
      firstIssueMessage(
        searchResponseSchema.safeParse({
          items: [{ ...baseTask, list: { ...baseTask.list, color: '#ffffff' } }],
          nextCursor: null,
        }),
      ),
    ).toBe('unknown_field');
    expect(
      firstIssueMessage(
        searchResponseSchema.safeParse({
          items: [],
          nextCursor: null,
          total: 0,
        }),
      ),
    ).toBe('unknown_field');
  });
});

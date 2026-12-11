import { nextOccurrence } from '@brinketask/core';
import { describe, expect, it } from 'vitest';

describe('server Temporal bootstrap', () => {
  it('provides globalThis.Temporal for @brinketask/core recurrence evaluation', () => {
    expect(globalThis.Temporal).toBeDefined();
    const res = nextOccurrence(
      {
        dateKind: 'datetime',
        dueDate: Temporal.PlainDate.from('2026-03-28'),
        dueTime: Temporal.PlainTime.from('02:30'),
        timeZone: 'Europe/Madrid',
        rrule: 'FREQ=DAILY',
        repeatFrom: 'due',
        seriesStart: Temporal.PlainDate.from('2026-03-28'),
        occurrenceCount: 0,
      },
      {
        completedAt: Temporal.Instant.from('2026-03-28T02:00:00Z'),
        userTimeZone: 'Europe/Madrid',
      },
    );
    expect(res.status).toBe('next');
    if (res.status === 'next') {
      expect(res.resolvedZdt?.toString()).toBe('2026-03-29T03:30:00+02:00[Europe/Madrid]');
    }
  });
});

import { describe, expect, it } from 'vitest';
import { isWithinUndoWindow, normalizeWallClockTime, UNDO_WINDOW_SECONDS } from './clock.js';
import { computeReminderJobIdempotencyKey } from './reminder-jobs.js';

describe('tasks clock and reminder-job helpers', () => {
  it('normalizes wall-clock time strings to HH:MM:SS', () => {
    expect(normalizeWallClockTime('09:00')).toBe('09:00:00');
    expect(normalizeWallClockTime('09:00:00')).toBe('09:00:00');
    expect(normalizeWallClockTime('23:59:59')).toBe('23:59:59');
  });

  it('enforces the 60 s server-side undo window boundary', () => {
    const base = Temporal.Instant.from('2026-06-01T10:00:00Z');
    expect(UNDO_WINDOW_SECONDS).toBe(60);
    expect(isWithinUndoWindow(base, base)).toBe(true);
    expect(isWithinUndoWindow(base.add({ seconds: 60 }), base)).toBe(true);
    expect(isWithinUndoWindow(base.add({ seconds: 60, milliseconds: 1 }), base)).toBe(false);
  });

  it('computes deterministic idempotency keys that normalize HH:MM vs HH:MM:SS', () => {
    const k1 = computeReminderJobIdempotencyKey({
      reminderId: '01950000-0000-7000-8000-000000000010',
      occurrenceDate: '2026-06-01',
      occurrenceTime: '09:00',
      generation: 1,
      snoozedFromJobId: null,
    });
    const k2 = computeReminderJobIdempotencyKey({
      reminderId: '01950000-0000-7000-8000-000000000010',
      occurrenceDate: '2026-06-01',
      occurrenceTime: '09:00:00',
      generation: 1,
      snoozedFromJobId: null,
    });
    const kNextGen = computeReminderJobIdempotencyKey({
      reminderId: '01950000-0000-7000-8000-000000000010',
      occurrenceDate: '2026-06-01',
      occurrenceTime: '09:00:00',
      generation: 2,
      snoozedFromJobId: null,
    });
    const kSnoozed = computeReminderJobIdempotencyKey({
      reminderId: '01950000-0000-7000-8000-000000000010',
      occurrenceDate: '2026-06-01',
      occurrenceTime: '09:00:00',
      generation: 1,
      snoozedFromJobId: '01950000-0000-7000-8000-000000000099',
    });

    expect(k1).toBe(k2);
    expect(k1).toMatch(/^[0-9a-f]{64}$/);
    expect(kNextGen).not.toBe(k1);
    expect(kSnoozed).not.toBe(k1);
  });
});

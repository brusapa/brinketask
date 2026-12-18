import { parseIsoPlainTime } from '@brinketask/core';

/** Injected wall clock returning the current UTC instant (no calendar logic on `Date`). */
export type InstantClock = () => Temporal.Instant;

/** Server-side undo window in seconds (UI toast is 10 s; 60 s margin absorbs latency). */
export const UNDO_WINDOW_SECONDS = 60;

/**
 * Converts a `Temporal.Instant` to a Postgres `timestamptz` Drizzle binding value (epoch ms only;
 * never used for calendar arithmetic).
 */
export function instantToDbTimestamp(instant: Temporal.Instant): Date {
  return new Date(instant.epochMilliseconds);
}

/**
 * Converts a Postgres `timestamptz` value returned by Drizzle into a `Temporal.Instant`
 * (epoch ms only; never used for calendar arithmetic).
 */
export function dbTimestampToInstant(timestamp: Date): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(timestamp.getTime());
}

/** Formats a Postgres `timestamptz` value as a canonical UTC ISO-8601 string via `Temporal`. */
export function formatDbTimestampIso(timestamp: Date): string {
  return dbTimestampToInstant(timestamp).toString();
}

/**
 * Normalizes a wall-clock time string (`HH:MM` or `HH:MM:SS`) to canonical `HH:MM:SS` matching
 * PostgreSQL's `time` output and `Temporal.PlainTime.prototype.toString()`.
 */
export function normalizeWallClockTime(value: string): string {
  const plain = parseIsoPlainTime(value);
  const hh = String(plain.hour).padStart(2, '0');
  const mm = String(plain.minute).padStart(2, '0');
  const ss = String(plain.second).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/** Formats a wall-clock time string (`HH:MM` or `HH:MM:SS`) as canonical `HH:MM`. */
export function formatWallClockHhMm(value: string): string {
  const plain = parseIsoPlainTime(value);
  const hh = String(plain.hour).padStart(2, '0');
  const mm = String(plain.minute).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Checks whether `now` is still within `UNDO_WINDOW_SECONDS` after `recordedAt` (inclusive).
 */
export function isWithinUndoWindow(now: Temporal.Instant, recordedAt: Temporal.Instant): boolean {
  const deadline = recordedAt.add({ seconds: UNDO_WINDOW_SECONDS });
  return Temporal.Instant.compare(now, deadline) <= 0;
}

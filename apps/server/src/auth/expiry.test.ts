import { describe, expect, it } from 'vitest';
import {
  bumpSessionTimes,
  DEFAULT_SESSION_POLICY,
  isSessionActive,
  newSessionTimes,
  type SessionPolicy,
} from './expiry.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const login = new Date('2026-12-11T09:00:00Z');
const at = (ms: number) => new Date(login.getTime() + ms);

describe('session expiry (default policy: 30-day sliding, 30-day absolute, 5-minute bump)', () => {
  it('starts with both expiries 30 days after the login', () => {
    expect(newSessionTimes(login)).toEqual({
      createdAt: login,
      lastSeenAt: login,
      expiresAt: at(30 * DAY),
      absoluteExpiresAt: at(30 * DAY),
    });
  });

  it('does not write more than once per bump interval', () => {
    const times = newSessionTimes(login);
    expect(bumpSessionTimes(times, at(4 * MINUTE + 59_999))).toBeNull();
    expect(bumpSessionTimes(times, at(5 * MINUTE))).toEqual({
      lastSeenAt: at(5 * MINUTE),
      expiresAt: at(30 * DAY),
    });
  });

  it('never extends the sliding expiry beyond the absolute one', () => {
    const times = newSessionTimes(login);
    const bump = bumpSessionTimes(times, at(29 * DAY));
    expect(bump?.expiresAt).toEqual(times.absoluteExpiresAt);
  });

  it('ends exactly at the absolute expiry even with constant activity', () => {
    let times = newSessionTimes(login);
    for (let t = 0; t < 30 * DAY; t += HOUR) {
      expect(isSessionActive(times, at(t))).toBe(true);
      const bump = bumpSessionTimes(times, at(t));
      if (bump) times = { ...times, ...bump };
    }
    expect(isSessionActive(times, at(30 * DAY - 1))).toBe(true);
    expect(isSessionActive(times, at(30 * DAY))).toBe(false);
  });

  it('uses a 5-minute bump interval', () => {
    expect(DEFAULT_SESSION_POLICY.bumpIntervalMs).toBe(5 * MINUTE);
  });
});

describe('session expiry with a shorter idle timeout (sliding vs absolute)', () => {
  const policy: SessionPolicy = {
    idleTtlMs: 1 * HOUR,
    absoluteTtlMs: 1 * DAY,
    bumpIntervalMs: MINUTE,
  };

  it('expires after the idle timeout without activity', () => {
    const times = newSessionTimes(login, policy);
    expect(times.expiresAt).toEqual(at(HOUR));
    expect(isSessionActive(times, at(HOUR - 1))).toBe(true);
    expect(isSessionActive(times, at(HOUR))).toBe(false);
  });

  it('slides with activity', () => {
    const times = newSessionTimes(login, policy);
    const bump = bumpSessionTimes(times, at(50 * MINUTE), policy);
    expect(bump).toEqual({ lastSeenAt: at(50 * MINUTE), expiresAt: at(110 * MINUTE) });
    expect(isSessionActive({ ...times, ...bump }, at(100 * MINUTE))).toBe(true);
  });

  it('is capped by the absolute expiry', () => {
    const times = newSessionTimes(login, policy);
    const bump = bumpSessionTimes(times, at(23 * HOUR + 30 * MINUTE), policy);
    expect(bump?.expiresAt).toEqual(at(DAY));
    expect(isSessionActive({ ...times, ...bump }, at(DAY))).toBe(false);
  });

  it('treats a session as expired when only the absolute expiry has passed', () => {
    expect(isSessionActive({ expiresAt: at(2 * DAY), absoluteExpiresAt: at(DAY) }, at(DAY))).toBe(
      false,
    );
  });
});

import { describe, expect, it, vi } from 'vitest';
import { createProbe, DatabaseTimeoutError } from './client.js';

/** A query that stays pending until `settle` is called, like one sent to a stalled database. */
function stalledQuery() {
  let settle: (error?: Error) => void = () => {};
  const query = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        settle = (error) => (error ? reject(error) : resolve());
      }),
  );
  return { query, settle: (error?: Error) => settle(error) };
}

const TIMEOUT_MS = 20;

describe('createProbe', () => {
  it('resolves when the query answers in time', async () => {
    const query = vi.fn(() => Promise.resolve());
    await expect(createProbe(query, TIMEOUT_MS)()).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('keeps a single query outstanding while the database is stalled', async () => {
    const { query, settle } = stalledQuery();
    const probe = createProbe(query, TIMEOUT_MS);

    // Repeated probes, one after another as a monitor would send them: each one times out...
    for (let i = 0; i < 5; i++) {
      await expect(probe()).rejects.toBeInstanceOf(DatabaseTimeoutError);
    }
    // ...and concurrent ones too, but none of them sends another query.
    const concurrent = await Promise.allSettled([probe(), probe(), probe()]);
    expect(concurrent.every((result) => result.status === 'rejected')).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);

    // Once the stalled query settles, the next probe sends a fresh one.
    settle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    query.mockImplementation(() => Promise.resolve());
    await expect(probe()).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('shares an in-flight query between concurrent callers', async () => {
    const { query, settle } = stalledQuery();
    const probe = createProbe(query, 1000);
    const results = Promise.all([probe(), probe(), probe()]);
    settle();
    await expect(results).resolves.toEqual([undefined, undefined, undefined]);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('propagates query errors and retries on the next call', async () => {
    const { query, settle } = stalledQuery();
    const probe = createProbe(query, 1000);
    const failing = probe();
    settle(new Error('connection refused'));
    await expect(failing).rejects.toThrow('connection refused');

    query.mockImplementation(() => Promise.resolve());
    await expect(probe()).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(2);
  });
});

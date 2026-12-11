import { afterEach, describe, expect, it, vi } from 'vitest';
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

  describe('after the deadline', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('reuses the cached timeout without new queries, timers or reactions', async () => {
      vi.useFakeTimers();
      // Plain functions, not `vi.fn`: a vitest spy attaches its own `then` to returned promises.
      let settle: (error?: Error) => void = () => {};
      let respond: () => Promise<void> = () =>
        new Promise<void>((resolve, reject) => {
          settle = (error) => (error ? reject(error) : resolve());
        });
      // Count the queries sent and the reactions attached to each query promise.
      const thenCalls: number[] = [];
      const counted = () => {
        const promise = respond();
        const index = thenCalls.push(0) - 1;
        const then = promise.then.bind(promise);
        promise.then = ((...args: Parameters<typeof then>) => {
          thenCalls[index] = (thenCalls[index] ?? 0) + 1;
          return then(...args);
        }) as typeof promise.then;
        return promise;
      };
      const probe = createProbe(counted, TIMEOUT_MS);

      const first = probe();
      const firstResult = expect(first).rejects.toBeInstanceOf(DatabaseTimeoutError);
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
      await firstResult;
      const timeoutError = await first.catch((error: unknown) => error);

      // Later callers get the very same, already rejected promise: they settle without any
      // timer having to fire, and nothing new is attached to the stalled query.
      const later = Array.from({ length: 1000 }, () => probe());
      expect(later.every((promise) => promise === first)).toBe(true);
      const results = await Promise.allSettled(later);
      expect(
        results.every((result) => result.status === 'rejected' && result.reason === timeoutError),
      ).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(thenCalls).toEqual([1]);

      // Recovery: once the stalled query settles the cache is cleared, and the next burst of
      // probes shares exactly one fresh query.
      settle();
      await vi.advanceTimersByTimeAsync(0);
      respond = () => Promise.resolve();
      const recovered = [probe(), probe(), probe()];
      expect(recovered[0]).not.toBe(first);
      await expect(Promise.all(recovered)).resolves.toEqual([undefined, undefined, undefined]);
      expect(thenCalls).toEqual([1, 1]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('clears the cache when the stalled query fails', async () => {
      vi.useFakeTimers();
      const { query, settle } = stalledQuery();
      const probe = createProbe(query, TIMEOUT_MS);

      const first = probe();
      const firstResult = expect(first).rejects.toBeInstanceOf(DatabaseTimeoutError);
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
      await firstResult;
      expect(probe()).toBe(first);

      settle(new Error('connection reset'));
      await vi.advanceTimersByTimeAsync(0);
      query.mockImplementation(() => Promise.resolve());
      await expect(probe()).resolves.toBeUndefined();
      expect(query).toHaveBeenCalledTimes(2);
    });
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

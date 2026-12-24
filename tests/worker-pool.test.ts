import { describe, expect, it } from 'vitest';
import { runWorkerPool } from '../src/shared/worker-pool';

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('runWorkerPool', () => {
  it('returns results in input order under parallel workers and never exceeds concurrency', async () => {
    const items = [5, 1, 4, 2, 3];
    const seenIndexes: Array<[number, number]> = [];
    let active = 0;
    let maxActive = 0;

    const results = await runWorkerPool(items, 2, async (item, index) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      seenIndexes.push([item, index]);
      await pause(item);
      active -= 1;
      return `${index}:${item * 10}`;
    });

    expect(results).toEqual(['0:50', '1:10', '2:40', '3:20', '4:30']);
    expect(maxActive).toBe(2);
    expect(seenIndexes).toHaveLength(items.length);
    expect(new Set(seenIndexes.map(([item, index]) => `${index}:${item}`))).toEqual(
      new Set(['0:5', '1:1', '2:4', '3:2', '4:3']),
    );
  });

  it('supports a different concurrency for each run', async () => {
    let active = 0;
    let maxActive = 0;
    const worker = async (item: number): Promise<number> => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await pause(2);
      active -= 1;
      return item;
    };

    await runWorkerPool([1, 2, 3, 4, 5], 1, worker);
    expect(maxActive).toBe(1);

    maxActive = 0;
    await runWorkerPool([1, 2, 3, 4, 5], 4, worker);
    expect(maxActive).toBe(4);
  });

  it('returns an empty result without invoking the worker for an empty list', async () => {
    let calls = 0;

    await expect(
      runWorkerPool([], 3, async (item: never) => {
        calls += 1;
        return item;
      }),
    ).resolves.toEqual([]);
    expect(calls).toBe(0);
  });

  it('rejects invalid concurrency before running workers', async () => {
    let calls = 0;
    const worker = async (item: number): Promise<number> => {
      calls += 1;
      return item;
    };

    for (const concurrency of [0, -1, 1.5, Number.NaN]) {
      await expect(runWorkerPool([1, 2], concurrency, worker)).rejects.toThrow(RangeError);
    }
    expect(calls).toBe(0);
  });

  it('propagates a worker failure after in-flight work settles', async () => {
    const failure = new Error('fetch failed');
    let active = 0;
    let maxActive = 0;

    await expect(
      runWorkerPool([1, 2, 3, 4, 5], 2, async (item) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await pause(2);
        active -= 1;
        if (item === 2) throw failure;
        return item;
      }),
    ).rejects.toBe(failure);
    expect(maxActive).toBeLessThanOrEqual(2);
  });
});

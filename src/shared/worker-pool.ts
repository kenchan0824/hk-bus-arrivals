/** Rejects values that cannot be used as a worker pool concurrency. */
export function validateConcurrency(concurrency: number): void {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`);
  }
}

/**
 * Runs an async worker over items with bounded concurrency.
 * Results are returned in input order regardless of completion order.
 */
export async function runWorkerPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  validateConcurrency(concurrency);

  const results = new Array<R>(items.length);
  if (items.length === 0) {
    return results;
  }

  const state: {
    nextIndex: number;
    failure: { index: number; error: unknown } | undefined;
  } = { nextIndex: 0, failure: undefined };
  const workerCount = Math.min(concurrency, items.length);

  function recordFailure(index: number, error: unknown): void {
    const existingFailure = state.failure;
    if (existingFailure === undefined || index < existingFailure.index) {
      state.failure = { index, error };
    }
  }

  async function consume(): Promise<void> {
    while (true) {
      if (state.failure !== undefined) {
        return;
      }

      const index = state.nextIndex;
      if (index >= items.length) {
        return;
      }
      state.nextIndex = index + 1;

      try {
        results[index] = await worker(items[index]!, index);
      } catch (error) {
        recordFailure(index, error);
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => consume()));

  const failure = state.failure;
  if (failure !== undefined) {
    throw failure.error;
  }

  return results;
}

import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

export const META_LOCK_NAME = '.stops-meta.lock';

export interface MetaLockOptions {
  /** Maximum time to wait for the meta lock before failing. Defaults to 30000ms. */
  lockTimeoutMs?: number;
  /** Delay between lock acquisition attempts. Defaults to 10ms. */
  lockRetryMs?: number;
  /** Injectable sleep used between lock acquisition attempts. */
  sleep?: (ms: number) => Promise<void>;
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

/**
 * Acquires the per-directory meta lock using an atomic `mkdir`, which
 * serialises meta updates both within one Node process and across processes.
 * Returns an idempotent release function.
 */
export async function acquireMetaLock(
  outputDir: string,
  options: MetaLockOptions = {},
): Promise<() => Promise<void>> {
  const lockTimeoutMs = options.lockTimeoutMs ?? 30_000;
  const lockRetryMs = options.lockRetryMs ?? 10;
  if (!Number.isFinite(lockTimeoutMs) || lockTimeoutMs < 0) {
    throw new RangeError(`lockTimeoutMs must be a non-negative finite number, got ${lockTimeoutMs}`);
  }
  if (!Number.isFinite(lockRetryMs) || lockRetryMs < 0) {
    throw new RangeError(`lockRetryMs must be a non-negative finite number, got ${lockRetryMs}`);
  }

  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const lockPath = join(outputDir, META_LOCK_NAME);
  const deadline = Date.now() + lockTimeoutMs;

  while (true) {
    try {
      await mkdir(lockPath);
      return async () => {
        await rm(lockPath, { recursive: true, force: true });
      };
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') {
        throw error;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out after ${lockTimeoutMs}ms waiting for the meta lock`);
      }
      await sleep(lockRetryMs);
    }
  }
}

/** Runs `action` while holding the meta lock and always releases it afterwards. */
export async function withMetaLock<T>(
  outputDir: string,
  action: () => Promise<T>,
  options: MetaLockOptions = {},
): Promise<T> {
  const release = await acquireMetaLock(outputDir, options);
  try {
    return await action();
  } finally {
    await release();
  }
}

import { randomUUID } from 'node:crypto';
import { copyFile, rename, rm, writeFile } from 'node:fs/promises';

/** Injectable filesystem operations used by the locked publish flow. */
export interface PipelineFileSystem {
  writeFile(path: string, data: string): Promise<void>;
  copyFile(from: string, to: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, options?: { force?: boolean; recursive?: boolean }): Promise<void>;
}

const NODE_FS: PipelineFileSystem = {
  writeFile: async (path, data) => {
    await writeFile(path, data, 'utf8');
  },
  copyFile: async (from, to) => {
    await copyFile(from, to);
  },
  rename: async (from, to) => {
    await rename(from, to);
  },
  rm: async (path, options) => {
    await rm(path, options);
  },
};

export function resolveFileSystem(overrides?: Partial<PipelineFileSystem>): PipelineFileSystem {
  return { ...NODE_FS, ...overrides };
}

/** Builds a temporary sibling path next to `targetPath`. */
export function temporaryPathFor(targetPath: string): string {
  return `${targetPath}.tmp-${process.pid}-${randomUUID()}`;
}

/** Builds a backup sibling path next to `targetPath`. */
export function backupPathFor(targetPath: string): string {
  return `${targetPath}.bak-${process.pid}-${randomUUID()}`;
}

/** Writes text to a temp file next to `targetPath`, then atomically renames it. */
export async function atomicWriteText(targetPath: string, text: string): Promise<void> {
  const tempPath = temporaryPathFor(targetPath);
  try {
    await writeFile(tempPath, text, 'utf8');
    await rename(tempPath, targetPath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

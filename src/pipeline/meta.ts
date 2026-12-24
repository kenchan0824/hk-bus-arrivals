import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OPERATORS, type Operator } from '../shared';

export const STOPS_META_FILENAME = 'stops-meta.json';
export const STOPS_META_SCHEMA_VERSION = 1;

export interface OperatorMetaEntry {
  updated_at: string;
  stops_count: number;
  sha1: string;
}

export interface StopsMeta {
  schema_version: 1;
  operators: Partial<Record<Operator, OperatorMetaEntry>>;
}

export interface CandidateSummary {
  sha1: string;
  stops_count: number;
}

export function stopsFilename(operator: Operator): string {
  return `stops-${operator}.json`;
}

export function createEmptyMeta(): StopsMeta {
  return { schema_version: STOPS_META_SCHEMA_VERSION, operators: {} };
}

export function sha1Hex(bytes: Uint8Array | string): string {
  return createHash('sha1').update(bytes).digest('hex');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates and returns meta JSON text. Rejects malformed meta rather than
 * silently replacing it, so a corrupt meta file cannot lose other Operators.
 */
export function parseStopsMeta(text: string, source: string): StopsMeta {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid ${source}: malformed JSON`, { cause: error });
  }

  if (!isRecord(parsed)) {
    throw new Error(`Invalid ${source}: expected an object`);
  }
  if (parsed.schema_version !== STOPS_META_SCHEMA_VERSION) {
    throw new Error(`Invalid ${source}: unsupported schema_version ${String(parsed.schema_version)}`);
  }
  if (!isRecord(parsed.operators)) {
    throw new Error(`Invalid ${source}: expected an operators object`);
  }

  const operators: Partial<Record<Operator, OperatorMetaEntry>> = {};
  for (const operator of OPERATORS) {
    const entry = parsed.operators[operator];
    if (entry === undefined) continue;
    if (!isRecord(entry)) {
      throw new Error(`Invalid ${source}: operator ${operator} entry must be an object`);
    }
    const { updated_at, stops_count, sha1 } = entry;
    if (typeof updated_at !== 'string' || updated_at.trim() === '') {
      throw new Error(`Invalid ${source}: operator ${operator} updated_at must be a non-blank string`);
    }
    if (
      typeof stops_count !== 'number' ||
      !Number.isInteger(stops_count) ||
      stops_count < 0
    ) {
      throw new Error(
        `Invalid ${source}: operator ${operator} stops_count must be a non-negative integer`,
      );
    }
    if (typeof sha1 !== 'string' || !/^[0-9a-f]{40}$/.test(sha1)) {
      throw new Error(`Invalid ${source}: operator ${operator} sha1 must be a 40-char hex digest`);
    }
    operators[operator] = { updated_at, stops_count, sha1 };
  }

  return { schema_version: STOPS_META_SCHEMA_VERSION, operators };
}

export function serializeStopsMeta(meta: StopsMeta): string {
  return `${JSON.stringify(meta, null, 2)}\n`;
}

export async function readStopsMeta(outputDir: string): Promise<StopsMeta> {
  const metaPath = join(outputDir, STOPS_META_FILENAME);
  let text: string;
  try {
    text = await readFile(metaPath, 'utf8');
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'ENOENT'
    ) {
      return createEmptyMeta();
    }
    throw error;
  }
  return parseStopsMeta(text, STOPS_META_FILENAME);
}

/**
 * Computes the SHA-1 of the exact candidate document bytes and the number of
 * Stops in the serialized document.
 */
export function summarizeStopsDocument(
  operator: Operator,
  documentText: string,
): CandidateSummary {
  let parsed: unknown;
  try {
    parsed = JSON.parse(documentText);
  } catch (error) {
    throw new Error(`Invalid candidate stops-${operator}.json: malformed JSON`, {
      cause: error,
    });
  }
  if (!isRecord(parsed) || parsed.schema_version !== 1 || parsed.operator !== operator) {
    throw new Error(
      `Invalid candidate stops-${operator}.json: expected schema_version 1 for Operator ${operator}`,
    );
  }
  if (!Array.isArray(parsed.stops)) {
    throw new Error(`Invalid candidate stops-${operator}.json: expected a stops array`);
  }

  return {
    sha1: sha1Hex(Buffer.from(documentText, 'utf8')),
    stops_count: parsed.stops.length,
  };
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

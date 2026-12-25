import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { OPERATORS, isErrorCode, isRecord, type Operator } from '../shared';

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

export function stopsFilename(operator: Operator): string {
  return `stops-${operator}.json`;
}

export function createEmptyMeta(): StopsMeta {
  return { schema_version: STOPS_META_SCHEMA_VERSION, operators: {} };
}

/** Replaces only one Operator's meta entry, keeping the others untouched. */
export function withOperatorMetaEntry(
  meta: StopsMeta,
  operator: Operator,
  entry: OperatorMetaEntry,
): StopsMeta {
  return {
    schema_version: STOPS_META_SCHEMA_VERSION,
    operators: { ...meta.operators, [operator]: entry },
  };
}

const ISO_INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isIsoInstant(value: string): boolean {
  return ISO_INSTANT_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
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
    if (typeof updated_at !== 'string' || !isIsoInstant(updated_at)) {
      throw new Error(
        `Invalid ${source}: operator ${operator} updated_at must be an ISO-8601 instant`,
      );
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
    if (isErrorCode(error, 'ENOENT')) {
      return createEmptyMeta();
    }
    throw error;
  }
  return parseStopsMeta(text, STOPS_META_FILENAME);
}

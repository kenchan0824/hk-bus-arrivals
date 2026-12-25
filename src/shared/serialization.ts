import { createHash } from 'node:crypto';
import { isRecord } from './raw';
import {
  StopValidationError,
  validateStop,
  type Operator,
  type Stop,
} from './stop';

/** Compares strings lexicographically by UTF-16 code unit. */
export function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * Compares identifiers numerically when both are decimal integers that fit
 * safely in a number, otherwise falls back to code-unit order.
 */
export function compareIdentifiers(left: string, right: string): number {
  if (/^\d+$/.test(left) && /^\d+$/.test(right)) {
    const leftNumber = Number(left);
    const rightNumber = Number(right);
    if (
      Number.isSafeInteger(leftNumber) &&
      Number.isSafeInteger(rightNumber) &&
      leftNumber !== rightNumber
    ) {
      return leftNumber - rightNumber;
    }
  }
  return compareCodeUnits(left, right);
}

/** Returns a new array sorted canonically by operator, then stop_id. */
export function sortStops(stops: readonly Stop[]): Stop[] {
  return [...stops].sort(
    (left, right) =>
      compareCodeUnits(left.operator, right.operator) ||
      compareCodeUnits(left.stop_id, right.stop_id),
  );
}

function canonicalStop(stop: Stop): Stop {
  return {
    operator: stop.operator,
    stop_id: stop.stop_id,
    name_tc: stop.name_tc,
    name_sc: stop.name_sc,
    name_en: stop.name_en,
    lat: stop.lat,
    lon: stop.lon,
    geohash: stop.geohash,
  };
}

/**
 * Produces the canonical UTF-8 JSON text for a per-Operator stops document.
 * Validates every Stop and keeps a fixed key order, sort order, indentation,
 * and trailing newline so identical Stops always serialize to identical bytes.
 */
export function serializeStopsDocument(operator: Operator, stops: readonly Stop[]): string {
  const validatedStops = stops.map((stop) => {
    const validStop = validateStop(stop);
    if (validStop.operator !== operator) {
      throw new StopValidationError([
        `Stop ${validStop.stop_id} belongs to ${validStop.operator}, not ${operator}`,
      ]);
    }
    return canonicalStop(validStop);
  });

  const sortedStops = sortStops(validatedStops);
  for (let index = 1; index < sortedStops.length; index += 1) {
    const previous = sortedStops[index - 1]!;
    const current = sortedStops[index]!;
    if (previous.operator === current.operator && previous.stop_id === current.stop_id) {
      throw new StopValidationError([
        `duplicate Stop ${current.operator}/${current.stop_id} cannot be serialized`,
      ]);
    }
  }

  const document = {
    schema_version: 1,
    operator,
    stops: sortedStops,
  };

  return `${JSON.stringify(document, null, 2)}\n`;
}

export interface CandidateSummary {
  sha1: string;
  stops_count: number;
}

export function sha1Hex(bytes: Uint8Array | string): string {
  return createHash('sha1').update(bytes).digest('hex');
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

/** Generic helpers for reading raw Operator API payload records. */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Returns the original non-blank string, or `undefined` for any other value. */
export function nonBlankString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** Reads a trimmed non-blank identifier, coercing finite numbers to strings. */
export function parseIdentifier(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return nonBlankString(value)?.trim();
}

/** Parses a coordinate from a number or numeric string; returns `NaN` when invalid. */
export function parseCoordinate(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : Number.NaN;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }
  return Number.NaN;
}

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

/** Keeps the existing non-blank value, otherwise takes a non-blank incoming value. */
export function firstNonBlank<T>(current: T, incoming: T): T {
  return isBlank(current) && !isBlank(incoming) ? incoming : current;
}

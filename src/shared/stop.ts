import Ajv, { type ErrorObject } from 'ajv';
import { encodeGeohash } from './geohash';

export const OPERATORS = ['KMB', 'CTB', 'NLB', 'GMB'] as const;
export type Operator = (typeof OPERATORS)[number];

export interface Stop {
  operator: Operator;
  stop_id: string;
  name_tc: string;
  name_sc: string;
  name_en: string;
  lat: number;
  lon: number;
  geohash: string;
}

export interface StopInput {
  operator: Operator;
  stop_id: string;
  name_tc?: string | null;
  name_sc?: string | null;
  name_en?: string | null;
  lat: number;
  lon: number;
}

const GEOHASH_PATTERN = '^[0123456789bcdefghjkmnpqrstuvwxyz]{7}$';

const NON_BLANK_STRING = {
  type: 'string',
  minLength: 1,
  pattern: '\\S',
} as const;

export const STOP_JSON_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  $id: 'https://hk-bus-arrivals.local/schemas/stop.json',
  title: 'Stop',
  type: 'object',
  additionalProperties: false,
  required: [
    'operator',
    'stop_id',
    'name_tc',
    'name_sc',
    'name_en',
    'lat',
    'lon',
    'geohash',
  ],
  properties: {
    operator: { type: 'string', enum: [...OPERATORS] },
    stop_id: NON_BLANK_STRING,
    name_tc: NON_BLANK_STRING,
    name_sc: NON_BLANK_STRING,
    name_en: NON_BLANK_STRING,
    lat: { type: 'number', minimum: -90, maximum: 90 },
    lon: { type: 'number', minimum: -180, maximum: 180 },
    geohash: { type: 'string', pattern: GEOHASH_PATTERN },
  },
} as const;

export class StopValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid Stop: ${issues.join('; ')}`);
    this.name = 'StopValidationError';
    this.issues = issues;
  }
}

const ajv = new Ajv({ allErrors: true });
const validateStopSchema = ajv.compile<Stop>(STOP_JSON_SCHEMA);

function formatSchemaErrors(errors: ErrorObject[] | null | undefined): string[] {
  return (errors ?? []).map((error) => {
    const path = error.instancePath || 'stop';
    return `${path} ${error.message ?? 'is invalid'}`;
  });
}

/** Validates a complete Stop, including that its geohash matches its coordinates. */
export function validateStop(value: unknown): Stop {
  if (!validateStopSchema(value)) {
    throw new StopValidationError(formatSchemaErrors(validateStopSchema.errors));
  }

  const stop = value as Stop;
  if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lon)) {
    throw new StopValidationError(['stop coordinates must be finite numbers']);
  }

  const expectedGeohash = encodeGeohash(stop.lat, stop.lon);
  if (stop.geohash !== expectedGeohash) {
    throw new StopValidationError([
      `geohash must be ${expectedGeohash} for coordinates (${stop.lat}, ${stop.lon})`,
    ]);
  }

  return stop;
}

function isMissingName(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function normalizeNameField(value: unknown, fallback: string): unknown {
  if (typeof value === 'string') {
    return value.trim() || fallback;
  }
  return isMissingName(value) ? fallback : value;
}

function normalizeStringField(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/**
 * Normalizes raw Operator data into the unified Stop shape:
 * trims text, fills missing languages from an available language (TC, then SC, then EN),
 * and derives the precision-7 geohash from the coordinates.
 */
export function normalizeStop(input: StopInput): Stop {
  const nameCandidates = [input.name_tc, input.name_sc, input.name_en]
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter((value) => value.length > 0);
  const fallbackName = nameCandidates[0];

  if (fallbackName === undefined) {
    throw new StopValidationError(['at least one of name_tc, name_sc, name_en is required']);
  }

  const operator = normalizeStringField(input.operator);
  const stopId = normalizeStringField(input.stop_id);
  const lat = input.lat;
  const lon = input.lon;
  const canDeriveGeohash =
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180;

  return validateStop({
    operator,
    stop_id: stopId,
    name_tc: normalizeNameField(input.name_tc, fallbackName),
    name_sc: normalizeNameField(input.name_sc, fallbackName),
    name_en: normalizeNameField(input.name_en, fallbackName),
    lat,
    lon,
    geohash: canDeriveGeohash ? encodeGeohash(lat, lon) : '',
  });
}

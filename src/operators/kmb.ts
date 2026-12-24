import {
  StopValidationError,
  createHttpClient,
  normalizeStop,
  serializeStopsDocument,
  type HttpClient,
  type HttpClientOptions,
  type Stop,
} from '../shared';

export interface CrawlOptions {
  /** Optional preconfigured shared HTTP client. */
  http?: HttpClient;
  /** Used to build the shared HTTP client when `http` is absent. */
  httpOptions?: HttpClientOptions;
}

const KMB_STOP_URL = 'https://data.etabus.gov.hk/v1/transport/kmb/stop';

interface RawKmbStop {
  stop?: unknown;
  name_en?: unknown;
  name_tc?: unknown;
  name_sc?: unknown;
  lat?: unknown;
  long?: unknown;
}

interface MergedKmbStop {
  stop_id: string;
  name_tc?: string;
  name_sc?: string;
  name_en?: string;
  lat?: number;
  long?: number;
}

function nonBlankString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function stopIdValue(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function coordinateValue(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function mergeRecords(rawData: readonly unknown[]): MergedKmbStop[] {
  const byStopId = new Map<string, MergedKmbStop>();

  for (const item of rawData) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new StopValidationError(['KMB stop record must be an object']);
    }
    const record = item as RawKmbStop;
    const stopId = stopIdValue(record.stop);
    if (stopId === undefined) {
      throw new StopValidationError(['KMB stop record is missing stop']);
    }

    let merged = byStopId.get(stopId);
    if (merged === undefined) {
      merged = { stop_id: stopId };
      byStopId.set(stopId, merged);
    }

    merged.name_tc ??= nonBlankString(record.name_tc);
    merged.name_sc ??= nonBlankString(record.name_sc);
    merged.name_en ??= nonBlankString(record.name_en);
    const lat = coordinateValue(record.lat);
    const long = coordinateValue(record.long);
    if (merged.lat === undefined && lat !== undefined) {
      merged.lat = lat;
    }
    if (merged.long === undefined && long !== undefined) {
      merged.long = long;
    }
  }

  return [...byStopId.values()];
}

function toStop(merged: MergedKmbStop): Stop {
  const { stop_id, lat, long } = merged;
  if (lat === undefined || !Number.isFinite(lat)) {
    throw new StopValidationError([`Stop ${stop_id} has invalid lat`]);
  }
  if (long === undefined || !Number.isFinite(long)) {
    throw new StopValidationError([`Stop ${stop_id} has invalid long`]);
  }

  return normalizeStop({
    operator: 'KMB',
    stop_id,
    name_tc: merged.name_tc,
    name_sc: merged.name_sc,
    name_en: merged.name_en,
    lat,
    lon: long,
  });
}

/**
 * Fetches KMB/LWB Stops from the bulk `/stop` endpoint and returns the
 * validated, deterministically serialized `stops-KMB.json` document bytes.
 */
export async function crawlKmbStops(options: CrawlOptions = {}): Promise<string> {
  const http = options.http ?? createHttpClient(options.httpOptions);
  const response = await http.getJson<{ data?: unknown }>(KMB_STOP_URL);

  if (
    response === null ||
    typeof response !== 'object' ||
    !Array.isArray(response.data)
  ) {
    throw new Error('Invalid KMB /stop response: expected a data array');
  }

  const stops = mergeRecords(response.data).map(toStop);
  return serializeStopsDocument('KMB', stops);
}

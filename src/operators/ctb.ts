import {
  createHttpClient,
  type HttpClient,
  type HttpClientOptions,
} from '../shared/http';
import { serializeStopsDocument } from '../shared/serialization';
import { normalizeStop, type Stop } from '../shared/stop';
import { runWorkerPool } from '../shared/worker-pool';

const CTB_BASE_URL = 'https://rt.data.gov.hk/v2/transport/citybus';

export interface CrawlOptions {
  http?: HttpClient;
  httpOptions?: HttpClientOptions;
  concurrency?: number;
}

interface RouteListResponse {
  data?: Array<{
    route?: string | number;
  }>;
}

interface RouteStopResponse {
  data?: Array<{
    stop?: string | number;
  }>;
}

interface StopResponse {
  data?: {
    stop?: string | number;
    name_tc?: string | null;
    name_sc?: string | null;
    name_en?: string | null;
    lat?: string | number | null;
    long?: string | number | null;
  };
}

interface RawStopRecord {
  stopId: string;
  name_tc?: string | null;
  name_sc?: string | null;
  name_en?: string | null;
  lat: number;
  lon: number;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function rawId(value: string | number | null | undefined): string | undefined {
  if (typeof value === 'number') {
    return String(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return undefined;
}

function parseCoordinate(value: string | number | null | undefined): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return Number(value);
  }
  return Number.NaN;
}

function hasText(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Merges raw per-Stop records for the same stop id deterministically:
 * the first non-blank value for each field wins, and blanks are filled from
 * later records; coordinates come from the first finite pair.
 */
function mergeRawStops(records: readonly RawStopRecord[]): RawStopRecord {
  const first = records[0];
  if (first === undefined) {
    throw new Error('cannot merge an empty list of Stop records');
  }

  const merged: RawStopRecord = {
    stopId: first.stopId,
    name_tc: first.name_tc,
    name_sc: first.name_sc,
    name_en: first.name_en,
    lat: first.lat,
    lon: first.lon,
  };

  for (const record of records.slice(1)) {
    if (!hasText(merged.name_tc) && hasText(record.name_tc)) {
      merged.name_tc = record.name_tc;
    }
    if (!hasText(merged.name_sc) && hasText(record.name_sc)) {
      merged.name_sc = record.name_sc;
    }
    if (!hasText(merged.name_en) && hasText(record.name_en)) {
      merged.name_en = record.name_en;
    }
    if (!Number.isFinite(merged.lat) || !Number.isFinite(merged.lon)) {
      if (Number.isFinite(record.lat) && Number.isFinite(record.lon)) {
        merged.lat = record.lat;
        merged.lon = record.lon;
      }
    }
  }

  return merged;
}

async function fetchRouteStopIds(
  http: HttpClient,
  routeCode: string,
  direction: 'inbound' | 'outbound',
): Promise<string[]> {
  const url = `${CTB_BASE_URL}/route-stop/CTB/${encodeURIComponent(routeCode)}/${direction}`;
  const response = await http.getJson<RouteStopResponse>(url);
  const data = Array.isArray(response?.data) ? response.data : [];
  const ids: string[] = [];
  for (const entry of data) {
    const stopId = rawId(entry?.stop);
    if (stopId !== undefined) {
      ids.push(stopId);
    }
  }
  return ids;
}

async function fetchStopRecord(http: HttpClient, stopId: string): Promise<RawStopRecord> {
  const url = `${CTB_BASE_URL}/stop/${encodeURIComponent(stopId)}`;
  const response = await http.getJson<StopResponse>(url);
  const data = response?.data ?? {};
  return {
    stopId,
    name_tc: data.name_tc,
    name_sc: data.name_sc,
    name_en: data.name_en,
    lat: parseCoordinate(data.lat),
    lon: parseCoordinate(data.long),
  };
}

/**
 * Crawls Citybus (CTB) Stops and returns the validated deterministic
 * `stops-CTB.json` document bytes.
 */
export async function crawlCtbStops(options: CrawlOptions = {}): Promise<string> {
  const http = options.http ?? createHttpClient(options.httpOptions);
  const concurrency = options.concurrency ?? 4;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`);
  }

  const routeList = await http.getJson<RouteListResponse>(`${CTB_BASE_URL}/route/CTB`);
  const routeCodes: string[] = [];
  const seenRoutes = new Set<string>();
  for (const entry of Array.isArray(routeList?.data) ? routeList.data : []) {
    const routeCode = rawId(entry?.route);
    if (routeCode !== undefined && !seenRoutes.has(routeCode)) {
      seenRoutes.add(routeCode);
      routeCodes.push(routeCode);
    }
  }
  routeCodes.sort(compareCodeUnits);

  const routeStopTasks = routeCodes.flatMap((routeCode) =>
    (['inbound', 'outbound'] as const).map((direction) => ({ routeCode, direction })),
  );
  const routeStopIdLists = await runWorkerPool(
    routeStopTasks,
    concurrency,
    ({ routeCode, direction }) => fetchRouteStopIds(http, routeCode, direction),
  );

  const seenStops = new Set<string>();
  for (const ids of routeStopIdLists) {
    for (const stopId of ids) {
      seenStops.add(stopId);
    }
  }
  const stopIds = [...seenStops].sort(compareCodeUnits);

  const fetchedRecords = await runWorkerPool(stopIds, concurrency, (stopId) =>
    fetchStopRecord(http, stopId),
  );

  const recordsByStop = new Map<string, RawStopRecord[]>();
  for (const record of fetchedRecords) {
    const existing = recordsByStop.get(record.stopId);
    if (existing === undefined) {
      recordsByStop.set(record.stopId, [record]);
    } else {
      existing.push(record);
    }
  }

  const stops: Stop[] = [];
  for (const stopId of stopIds) {
    const rawRecords = recordsByStop.get(stopId);
    if (rawRecords === undefined) {
      continue;
    }
    const merged = mergeRawStops(rawRecords);
    stops.push(
      normalizeStop({
        operator: 'CTB',
        stop_id: merged.stopId,
        name_tc: merged.name_tc,
        name_sc: merged.name_sc,
        name_en: merged.name_en,
        lat: merged.lat,
        lon: merged.lon,
      }),
    );
  }

  return serializeStopsDocument('CTB', stops);
}

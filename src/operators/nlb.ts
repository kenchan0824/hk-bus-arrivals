import {
  createHttpClient,
  type HttpClient,
  type HttpClientOptions,
} from '../shared/http';
import { serializeStopsDocument } from '../shared/serialization';
import { normalizeStop, type Stop } from '../shared/stop';
import { runWorkerPool } from '../shared/worker-pool';

const ROUTE_LIST_URL = 'https://rt.data.gov.hk/v2/transport/nlb/route.php?action=list';
const STOP_LIST_BASE_URL = 'https://rt.data.gov.hk/v2/transport/nlb/stop.php';

export interface CrawlOptions {
  /** Optional preconfigured shared HTTP client. */
  http?: HttpClient;
  /** Options used to build the shared HTTP client when `http` is absent. */
  httpOptions?: HttpClientOptions;
  /** Positive integer bound for the per-route stop-list worker pool. Defaults to 4. */
  concurrency?: number;
}

interface RawStop {
  stop_id: string;
  name_tc: unknown;
  name_sc: unknown;
  name_en: unknown;
  lat: number;
  lon: number;
}

interface MergedStop {
  stop_id: string;
  name_tc: unknown;
  name_sc: unknown;
  name_en: unknown;
  lat: number;
  lon: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

function firstNonBlank(current: unknown, incoming: unknown): unknown {
  return isBlank(current) && !isBlank(incoming) ? incoming : current;
}

function compareRouteIds(left: string, right: string): number {
  const leftNumeric = /^\d+$/.test(left);
  const rightNumeric = /^\d+$/.test(right);
  if (leftNumeric && rightNumeric) {
    const leftNumber = Number(left);
    const rightNumber = Number(right);
    if (leftNumber !== rightNumber) {
      return leftNumber - rightNumber;
    }
  }
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function parseRouteIds(response: unknown): string[] {
  if (!isRecord(response) || !Array.isArray(response.routes)) {
    throw new Error('NLB route list response is malformed: expected a routes array');
  }

  const routeIds = new Set<string>();
  for (const route of response.routes) {
    if (!isRecord(route) || route.routeId === null || route.routeId === undefined) {
      throw new Error('NLB route list response contains a route without routeId');
    }
    const routeId = String(route.routeId).trim();
    if (routeId === '') {
      throw new Error('NLB route list response contains a blank routeId');
    }
    routeIds.add(routeId);
  }

  return [...routeIds].sort(compareRouteIds);
}

function parseCoordinate(value: unknown): number {
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? Number.NaN : Number(trimmed);
  }
  return Number.NaN;
}

function parseStop(record: unknown, routeId: string): RawStop {
  if (!isRecord(record)) {
    throw new Error(`NLB stop list for route ${routeId} contains a non-object stop`);
  }
  if (record.stopId === null || record.stopId === undefined) {
    throw new Error(`NLB stop list for route ${routeId} contains a stop without stopId`);
  }
  const stopId = String(record.stopId).trim();
  if (stopId === '') {
    throw new Error(`NLB stop list for route ${routeId} contains a blank stopId`);
  }

  return {
    stop_id: stopId,
    name_tc: record.stopName_c,
    name_sc: record.stopName_s,
    name_en: record.stopName_e,
    lat: parseCoordinate(record.latitude),
    lon: parseCoordinate(record.longitude),
  };
}

function parseStopList(response: unknown, routeId: string): RawStop[] {
  if (!isRecord(response) || !Array.isArray(response.stops)) {
    throw new Error(`NLB stop list for route ${routeId} is malformed: expected a stops array`);
  }
  return response.stops.map((stop) => parseStop(stop, routeId));
}

function mergeStops(records: readonly RawStop[]): MergedStop[] {
  const merged = new Map<string, MergedStop>();

  for (const record of records) {
    const existing = merged.get(record.stop_id);
    if (existing === undefined) {
      merged.set(record.stop_id, { ...record });
      continue;
    }

    existing.name_tc = firstNonBlank(existing.name_tc, record.name_tc);
    existing.name_sc = firstNonBlank(existing.name_sc, record.name_sc);
    existing.name_en = firstNonBlank(existing.name_en, record.name_en);
    if (!Number.isFinite(existing.lat) && Number.isFinite(record.lat)) {
      existing.lat = record.lat;
    }
    if (!Number.isFinite(existing.lon) && Number.isFinite(record.lon)) {
      existing.lon = record.lon;
    }
  }

  return [...merged.values()];
}

export async function crawlNlbStops(options: CrawlOptions = {}): Promise<string> {
  const concurrency = options.concurrency ?? 4;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`);
  }

  const http = options.http ?? createHttpClient(options.httpOptions);

  const routeList = await http.getJson<unknown>(ROUTE_LIST_URL);
  const routeIds = parseRouteIds(routeList);

  const stopLists = await runWorkerPool(routeIds, concurrency, async (routeId) => {
    const url = `${STOP_LIST_BASE_URL}?action=list&routeId=${encodeURIComponent(routeId)}`;
    const response = await http.getJson<unknown>(url);
    return parseStopList(response, routeId);
  });

  const stops: Stop[] = mergeStops(stopLists.flat()).map((record) =>
    normalizeStop({
      operator: 'NLB',
      stop_id: record.stop_id,
      name_tc: record.name_tc as string | null | undefined,
      name_sc: record.name_sc as string | null | undefined,
      name_en: record.name_en as string | null | undefined,
      lat: record.lat,
      lon: record.lon,
    }),
  );

  return serializeStopsDocument('NLB', stops);
}

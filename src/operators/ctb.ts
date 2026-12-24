import {
  compareCodeUnits,
  createHttpClient,
  normalizeStop,
  runWorkerPool,
  serializeStopsDocument,
  type HttpClient,
  type HttpClientOptions,
  type Stop,
} from '../shared';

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
  const recordsByStop = new Map(fetchedRecords.map((record) => [record.stopId, record]));

  const stops: Stop[] = [];
  for (const stopId of stopIds) {
    const record = recordsByStop.get(stopId);
    if (record === undefined) {
      continue;
    }
    stops.push(
      normalizeStop({
        operator: 'CTB',
        stop_id: record.stopId,
        name_tc: record.name_tc,
        name_sc: record.name_sc,
        name_en: record.name_en,
        lat: record.lat,
        lon: record.lon,
      }),
    );
  }

  return serializeStopsDocument('CTB', stops);
}

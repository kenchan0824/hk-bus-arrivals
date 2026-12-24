import {
  StopValidationError,
  createHttpClient,
  normalizeStop,
  runWorkerPool,
  serializeStopsDocument,
  type HttpClient,
  type HttpClientOptions,
  type Stop,
} from '../shared';

const BASE_URL = 'https://data.etagmb.gov.hk';
const ROUTE_LIST_URL = `${BASE_URL}/route`;
const CSDI_URL =
  'https://portal.csdi.gov.hk/csdi-webpage/file-api?dataset_id=td_rcd_1638874728005_80512&format=geojson&layer_name=STOP_GMB';
const REGIONS = ['HKI', 'KLN', 'NT'] as const;
type Region = (typeof REGIONS)[number];
const DEFAULT_CONCURRENCY = 4;

export interface CrawlOptions {
  http?: HttpClient;
  httpOptions?: HttpClientOptions;
  concurrency?: number;
}

interface RouteListResponse {
  data?: {
    routes?: Record<string, unknown>;
  };
}

interface RouteDetailDirection {
  route_seq?: unknown;
}

interface RouteDetailEntry {
  route_id?: unknown;
  directions?: unknown;
}

interface RouteDetailResponse {
  data?: unknown;
}

interface RouteStopEntry {
  stop_id?: unknown;
  name_tc?: unknown;
  name_sc?: unknown;
  name_en?: unknown;
}

interface RouteStopResponse {
  data?: {
    route_stops?: unknown;
  };
}

interface GeoJsonFeature {
  geometry?: {
    coordinates?: unknown;
  };
  properties?: {
    STOP_ID?: unknown;
  };
}

interface GeoJsonResponse {
  features?: unknown;
}

interface RouteRequest {
  region: Region;
  routeCode: string;
}

interface RouteStopRequest {
  routeId: string;
  routeSeq: string;
}

interface MergedNames {
  name_tc?: string;
  name_sc?: string;
  name_en?: string;
}

interface Coordinates {
  lat: number;
  lon: number;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareIdentifier(left: string, right: string): number {
  if (/^\d+$/.test(left) && /^\d+$/.test(right)) {
    const leftNumber = Number(left);
    const rightNumber = Number(right);
    if (Number.isSafeInteger(leftNumber) && Number.isSafeInteger(rightNumber)) {
      return leftNumber - rightNumber;
    }
  }
  return compareCodeUnits(left, right);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function pickName(current: string | undefined, candidate: unknown): string | undefined {
  if (isNonBlankString(current)) {
    return current;
  }
  return isNonBlankString(candidate) ? candidate : current;
}

function asId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (isNonBlankString(value)) {
    return value.trim();
  }
  return undefined;
}

function parseRouteRequests(
  response: RouteListResponse,
): RouteRequest[] {
  const routes = response?.data?.routes;
  if (routes === null || typeof routes !== 'object' || Array.isArray(routes)) {
    throw new Error('GMB route list response is malformed: expected a routes object');
  }

  const requests: RouteRequest[] = [];

  for (const region of REGIONS) {
    const rawCodes = routes[region];
    if (!Array.isArray(rawCodes)) {
      throw new Error(`GMB route list response is missing routes for region ${region}`);
    }
    const codes = rawCodes
      .map((code) => asId(code))
      .filter((code): code is string => code !== undefined);
    const uniqueCodes = Array.from(new Set(codes)).sort(compareCodeUnits);

    for (const routeCode of uniqueCodes) {
      requests.push({ region, routeCode });
    }
  }

  return requests;
}

function parseRouteStopRequests(response: RouteDetailResponse): RouteStopRequest[] {
  const rawData = response?.data;
  const entries: unknown[] = Array.isArray(rawData) ? rawData : rawData ? [rawData] : [];
  const requests: RouteStopRequest[] = [];

  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object') continue;
    const route = entry as RouteDetailEntry;
    const routeId = asId(route.route_id);
    if (routeId === undefined || !Array.isArray(route.directions)) continue;

    for (const direction of route.directions) {
      if (direction === null || typeof direction !== 'object') continue;
      const routeSeq = asId((direction as RouteDetailDirection).route_seq);
      if (routeSeq === undefined) continue;
      requests.push({ routeId, routeSeq });
    }
  }

  requests.sort(
    (left, right) =>
      compareIdentifier(left.routeId, right.routeId) ||
      compareIdentifier(left.routeSeq, right.routeSeq),
  );
  return requests;
}

function collectNames(
  requests: readonly RouteStopRequest[],
  results: readonly (readonly RouteStopEntry[])[],
): Map<string, MergedNames> {
  const namesById = new Map<string, MergedNames>();

  for (let index = 0; index < requests.length; index += 1) {
    const records = results[index] ?? [];
    for (const record of records) {
      if (record === null || typeof record !== 'object') continue;
      const stopId = asId(record.stop_id);
      if (stopId === undefined) continue;

      let names = namesById.get(stopId);
      if (names === undefined) {
        names = {};
        namesById.set(stopId, names);
      }

      names.name_tc = pickName(names.name_tc, record.name_tc);
      names.name_sc = pickName(names.name_sc, record.name_sc);
      names.name_en = pickName(names.name_en, record.name_en);
    }
  }

  return namesById;
}

function collectCoordinates(response: GeoJsonResponse): {
  geoStopIds: Set<string>;
  coordinatesById: Map<string, Coordinates>;
} {
  const geoStopIds = new Set<string>();
  const coordinatesById = new Map<string, Coordinates>();
  if (!Array.isArray(response?.features)) {
    throw new Error('CSDI STOP_GMB GeoJSON is malformed: expected a features array');
  }
  const features: unknown[] = response.features;

  for (const feature of features) {
    if (feature === null || typeof feature !== 'object') continue;
    const typedFeature = feature as GeoJsonFeature;
    const stopId = asId(typedFeature.properties?.STOP_ID);
    if (stopId === undefined) continue;

    geoStopIds.add(stopId);
    const rawCoordinates = typedFeature.geometry?.coordinates;
    if (!Array.isArray(rawCoordinates) || rawCoordinates.length < 2) continue;

    const lon = rawCoordinates[0];
    const lat = rawCoordinates[1];
    if (
      typeof lon !== 'number' ||
      typeof lat !== 'number' ||
      !Number.isFinite(lon) ||
      !Number.isFinite(lat)
    ) {
      continue;
    }

    if (!coordinatesById.has(stopId)) {
      coordinatesById.set(stopId, { lat, lon });
    }
  }

  return { geoStopIds, coordinatesById };
}

/**
 * Crawls GMB Stops by joining CSDI STOP_GMB coordinates with route-stop names
 * keyed by Stop ID, then returns the canonical stops-GMB.json document text.
 */
export async function crawlGmbStops(options: CrawlOptions = {}): Promise<string> {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a positive integer, got ${concurrency}`);
  }
  const http = options.http ?? createHttpClient(options.httpOptions);

  const routeList = await http.getJson<RouteListResponse>(ROUTE_LIST_URL);
  const routeRequests = parseRouteRequests(routeList);

  const routeDetails = await runWorkerPool(routeRequests, concurrency, (request) =>
    http.getJson<RouteDetailResponse>(
      `${BASE_URL}/route/${request.region}/${encodeURIComponent(request.routeCode)}`,
    ),
  );

  const routeStopRequests: RouteStopRequest[] = [];
  const seenRouteStops = new Set<string>();
  for (const detail of routeDetails) {
    for (const request of parseRouteStopRequests(detail)) {
      const key = `${request.routeId}/${request.routeSeq}`;
      if (seenRouteStops.has(key)) continue;
      seenRouteStops.add(key);
      routeStopRequests.push(request);
    }
  }

  const routeStopResults = await runWorkerPool(routeStopRequests, concurrency, async (request) => {
    const response = await http.getJson<RouteStopResponse>(
      `${BASE_URL}/route-stop/${encodeURIComponent(request.routeId)}/${encodeURIComponent(
        request.routeSeq,
      )}`,
    );
    const rawStops = response?.data?.route_stops;
    if (!Array.isArray(rawStops)) {
      throw new Error(
        `GMB route-stop response for ${request.routeId}/${request.routeSeq} is malformed: expected a route_stops array`,
      );
    }
    return rawStops as RouteStopEntry[];
  });

  const namesById = collectNames(routeStopRequests, routeStopResults);

  const geoJson = await http.getJson<GeoJsonResponse>(CSDI_URL);
  const { geoStopIds, coordinatesById } = collectCoordinates(geoJson);

  const stopIds = Array.from(new Set([...namesById.keys(), ...geoStopIds])).sort(compareCodeUnits);

  const stops: Stop[] = stopIds.map((stopId) => {
    const coordinates = coordinatesById.get(stopId);
    if (coordinates === undefined) {
      throw new StopValidationError([
        `Stop ${stopId} has route-stop names but no CSDI STOP_GMB coordinates`,
      ]);
    }

    const names = namesById.get(stopId);
    if (names === undefined) {
      throw new StopValidationError([
        `Stop ${stopId} has CSDI STOP_GMB coordinates but no route-stop names`,
      ]);
    }

    return normalizeStop({
      operator: 'GMB',
      stop_id: stopId,
      name_tc: names.name_tc,
      name_sc: names.name_sc,
      name_en: names.name_en,
      lat: coordinates.lat,
      lon: coordinates.lon,
    });
  });

  return serializeStopsDocument('GMB', stops);
}

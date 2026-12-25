import {
  compareCodeUnits,
  compareIdentifiers,
  createHttpClient,
  firstNonBlank,
  isRecord,
  nonBlankString,
  normalizeStop,
  parseCoordinate,
  parseIdentifier,
  runWorkerPool,
  serializeStopsDocument,
  validateConcurrency,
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

function parseRouteRequests(
  response: RouteListResponse,
): RouteRequest[] {
  const routes = response?.data?.routes;
  if (!isRecord(routes)) {
    throw new Error('GMB route list response is malformed: expected a routes object');
  }

  const requests: RouteRequest[] = [];

  for (const region of REGIONS) {
    const rawCodes = routes[region];
    if (!Array.isArray(rawCodes)) {
      throw new Error(`GMB route list response is missing routes for region ${region}`);
    }
    const codes = rawCodes
      .map((code) => parseIdentifier(code))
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
    if (!isRecord(entry)) continue;
    const route = entry as RouteDetailEntry;
    const routeId = parseIdentifier(route.route_id);
    if (routeId === undefined || !Array.isArray(route.directions)) continue;

    for (const direction of route.directions) {
      if (!isRecord(direction)) continue;
      const routeSeq = parseIdentifier((direction as RouteDetailDirection).route_seq);
      if (routeSeq === undefined) continue;
      requests.push({ routeId, routeSeq });
    }
  }

  requests.sort(
    (left, right) =>
      compareIdentifiers(left.routeId, right.routeId) ||
      compareIdentifiers(left.routeSeq, right.routeSeq),
  );
  return requests;
}

function collectNames(
  results: readonly (readonly RouteStopEntry[])[],
): Map<string, MergedNames> {
  const namesById = new Map<string, MergedNames>();

  for (const records of results) {
    for (const record of records) {
      if (!isRecord(record)) continue;
      const stopId = parseIdentifier(record.stop_id);
      if (stopId === undefined) continue;

      let names = namesById.get(stopId);
      if (names === undefined) {
        names = {};
        namesById.set(stopId, names);
      }

      names.name_tc = firstNonBlank(names.name_tc, nonBlankString(record.name_tc));
      names.name_sc = firstNonBlank(names.name_sc, nonBlankString(record.name_sc));
      names.name_en = firstNonBlank(names.name_en, nonBlankString(record.name_en));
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
    if (!isRecord(feature)) continue;
    const typedFeature = feature as GeoJsonFeature;
    const stopId = parseIdentifier(typedFeature.properties?.STOP_ID);
    if (stopId === undefined) continue;

    geoStopIds.add(stopId);
    const rawCoordinates = typedFeature.geometry?.coordinates;
    if (!Array.isArray(rawCoordinates) || rawCoordinates.length < 2) continue;

    const lon = parseCoordinate(rawCoordinates[0]);
    const lat = parseCoordinate(rawCoordinates[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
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
  validateConcurrency(concurrency);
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

  const namesById = collectNames(routeStopResults);

  const geoJson = await http.getJson<GeoJsonResponse>(CSDI_URL);
  const { geoStopIds, coordinatesById } = collectCoordinates(geoJson);

  const stopIds = Array.from(new Set([...namesById.keys(), ...geoStopIds])).sort(compareCodeUnits);

  // A Stop is only publishable when both sources join: CSDI supplies its
  // coordinates and route-stop responses supply its trilingual names. A new
  // route can appear on route-stop before the CSDI snapshot catches up, so
  // unjoined records are skipped rather than failing the whole GMB crawl.
  const stops: Stop[] = [];
  for (const stopId of stopIds) {
    const coordinates = coordinatesById.get(stopId);
    const names = namesById.get(stopId);
    if (coordinates === undefined || names === undefined) continue;

    stops.push(
      normalizeStop({
        operator: 'GMB',
        stop_id: stopId,
        name_tc: names.name_tc,
        name_sc: names.name_sc,
        name_en: names.name_en,
        lat: coordinates.lat,
        lon: coordinates.lon,
      }),
    );
  }

  return serializeStopsDocument('GMB', stops);
}

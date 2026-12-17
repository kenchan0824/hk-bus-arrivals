// GMB adapter: region route codes → route details (route_id + directions)
// → per-direction route-stops (which carry stop names) → per-stop detail
// for coordinates (only /stop/{id} has WGS84 coords). Disabled stops are
// skipped and remembered as disabled in the shared StopDetailCache.

import { mapWithConcurrency } from "../http";
import type { CrawlContext, RawStop, StopSourceAdapter } from "./types";

const GMB_ROUTES_URL = "https://data.etagmb.gov.hk/route";
const gmbRouteUrl = (region: string, routeCode: string) =>
  `https://data.etagmb.gov.hk/route/${encodeURIComponent(region)}/${encodeURIComponent(routeCode)}`;
const gmbRouteStopUrl = (routeId: number, routeSeq: number) =>
  `https://data.etagmb.gov.hk/route-stop/${routeId}/${routeSeq}`;
const gmbStopUrl = (stopId: string) =>
  `https://data.etagmb.gov.hk/stop/${encodeURIComponent(stopId)}`;

interface GmbRoutesResponse {
  data: {
    routes: Record<string, string[]>;
  };
}

interface GmbRouteResponse {
  data: Array<{
    route_id: number;
    directions?: Array<{ route_seq: number }>;
  }>;
}

interface GmbRouteStopResponse {
  data: {
    route_stops?: Array<{
      stop_id: number;
      name_en: string;
      name_tc?: string;
      name_sc?: string;
    }>;
  };
}

interface GmbStopResponse {
  data: {
    enabled: boolean;
    coordinates: {
      wgs84: {
        latitude: number;
        longitude: number;
      };
    };
  };
}

interface GmbStopName {
  nameEn: string;
  nameTc?: string;
  nameSc?: string;
}

export const gmbAdapter: StopSourceAdapter = {
  operator: "gmb",
  async fetchStops(ctx: CrawlContext): Promise<RawStop[]> {
    const routesResponse = await ctx.getJson<GmbRoutesResponse>(GMB_ROUTES_URL);
    const routeCodes: Array<{ region: string; routeCode: string }> = [];
    for (const [region, codes] of Object.entries(routesResponse.data.routes ?? {})) {
      for (const code of codes ?? []) {
        routeCodes.push({ region, routeCode: String(code) });
      }
    }

    const routeResponses = await mapWithConcurrency(routeCodes, ctx.concurrency, ({ region, routeCode }) =>
      ctx.getJson<GmbRouteResponse>(gmbRouteUrl(region, routeCode)),
    );

    const routeStops: Array<{ routeId: number; routeSeq: number }> = [];
    const seenRouteStops = new Set<string>();
    for (const response of routeResponses) {
      for (const route of response.data ?? []) {
        for (const direction of route.directions ?? []) {
          const key = `${route.route_id}:${direction.route_seq}`;
          if (!seenRouteStops.has(key)) {
            seenRouteStops.add(key);
            routeStops.push({ routeId: route.route_id, routeSeq: direction.route_seq });
          }
        }
      }
    }

    const routeStopResponses = await mapWithConcurrency(routeStops, ctx.concurrency, ({ routeId, routeSeq }) =>
      ctx.getJson<GmbRouteStopResponse>(gmbRouteStopUrl(routeId, routeSeq)),
    );

    const names = new Map<string, GmbStopName>();
    for (const response of routeStopResponses) {
      for (const row of response.data?.route_stops ?? []) {
        const stopId = String(row.stop_id);
        if (!names.has(stopId)) {
          names.set(stopId, {
            nameEn: row.name_en,
            nameTc: row.name_tc,
            nameSc: row.name_sc,
          });
        }
      }
    }

    const stopIds = Array.from(names.keys());
    const stops = await mapWithConcurrency(
      stopIds,
      ctx.concurrency,
      async (stopId): Promise<RawStop | null> => {
        const name = names.get(stopId)!;
        const cached = ctx.cache.get("gmb", stopId);
        if (cached) {
          if (cached.enabled === false) return null;
          return {
            stopId,
            nameEn: cached.nameEn,
            nameTc: cached.nameTc,
            nameSc: cached.nameSc,
            lat: cached.lat,
            lng: cached.lng,
          };
        }

        const response = await ctx.getJson<GmbStopResponse>(gmbStopUrl(stopId));
        const row = response.data;
        const enabled = row.enabled !== false;
        const details = {
          ...name,
          lat: row.coordinates.wgs84.latitude,
          lng: row.coordinates.wgs84.longitude,
          enabled,
        };
        ctx.cache.set("gmb", stopId, details);
        if (!enabled) return null;
        return {
          stopId,
          nameEn: name.nameEn,
          nameTc: name.nameTc,
          nameSc: name.nameSc,
          lat: details.lat,
          lng: details.lng,
        };
      },
    );

    return stops
      .filter((stop): stop is RawStop => stop !== null)
      .sort((a, b) => (a.stopId < b.stopId ? -1 : a.stopId > b.stopId ? 1 : 0));
  },
};

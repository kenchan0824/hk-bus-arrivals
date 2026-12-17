// Citybus adapter: no bulk stop list exists, so crawl the route list, then
// inbound/outbound route-stops per route, then fetch each unique stop's
// details (names + coordinates) once — cached across runs in the shared
// StopDetailCache to avoid thousands of repeat requests.

import { mapWithConcurrency } from "../http";
import type { CrawlContext, RawStop, StopSourceAdapter } from "./types";

const CTB_ROUTES_URL = "https://rt.data.gov.hk/v2/transport/citybus/route/CTB";
const ctbRouteStopUrl = (route: string, dir: "inbound" | "outbound") =>
  `https://rt.data.gov.hk/v2/transport/citybus/route-stop/CTB/${encodeURIComponent(route)}/${dir}`;
const ctbStopUrl = (stopId: string) =>
  `https://rt.data.gov.hk/v2/transport/citybus/stop/${encodeURIComponent(stopId)}`;

interface CtbRoutesResponse {
  data: Array<{ route: string }>;
}

interface CtbRouteStopResponse {
  data?: Array<{ stop: string }>;
}

interface CtbStopResponse {
  data: {
    stop: string;
    name_en: string;
    name_tc?: string;
    name_sc?: string;
    lat: string;
    long: string;
  };
}

export const ctbAdapter: StopSourceAdapter = {
  operator: "ctb",
  async fetchStops(ctx: CrawlContext): Promise<RawStop[]> {
    const routesResponse = await ctx.getJson<CtbRoutesResponse>(CTB_ROUTES_URL);
    const routeList: string[] = [];
    const seenRoutes = new Set<string>();
    for (const row of routesResponse.data ?? []) {
      const route = String(row.route);
      if (!seenRoutes.has(route)) {
        seenRoutes.add(route);
        routeList.push(route);
      }
    }

    const checks = routeList.flatMap((route) =>
      (["inbound", "outbound"] as const).map((dir) => ({ route, dir })),
    );
    const routeStopResponses = await mapWithConcurrency(checks, ctx.concurrency, ({ route, dir }) =>
      ctx.getJson<CtbRouteStopResponse>(ctbRouteStopUrl(route, dir)),
    );

    const stopIds: string[] = [];
    const seenStops = new Set<string>();
    for (const response of routeStopResponses) {
      for (const row of response.data ?? []) {
        const stopId = String(row.stop);
        if (!seenStops.has(stopId)) {
          seenStops.add(stopId);
          stopIds.push(stopId);
        }
      }
    }

    const stops = await mapWithConcurrency(stopIds, ctx.concurrency, async (stopId): Promise<RawStop> => {
      const cached = ctx.cache.get("ctb", stopId);
      if (cached) {
        return { stopId, ...cached };
      }
      const response = await ctx.getJson<CtbStopResponse>(ctbStopUrl(stopId));
      const row = response.data;
      const details = {
        nameEn: row.name_en,
        nameTc: row.name_tc,
        nameSc: row.name_sc,
        lat: Number(row.lat),
        lng: Number(row.long),
      };
      ctx.cache.set("ctb", stopId, details);
      return { stopId, ...details };
    });

    return stops.sort((a, b) => (a.stopId < b.stopId ? -1 : a.stopId > b.stopId ? 1 : 0));
  },
};

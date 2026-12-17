// NLB adapter: fetches the route list, then the per-route stop list (which
// includes coordinates) for each unique routeId, deduping stops shared
// across routes. Requests run with bounded concurrency.

import { mapWithConcurrency } from "../http";
import type { CrawlContext, RawStop, StopSourceAdapter } from "./types";

const NLB_ROUTES_URL = "https://rt.data.gov.hk/v2/transport/nlb/route.php?action=list";
const nlbStopListUrl = (routeId: string) =>
  `https://rt.data.gov.hk/v2/transport/nlb/stop.php?action=list&routeId=${encodeURIComponent(routeId)}`;

interface NlbRoutesResponse {
  routes: Array<{ routeId: number | string }>;
}

interface NlbStopRow {
  stopId: number | string;
  stopName_e: string;
  stopName_c?: string;
  stopName_s?: string;
  latitude: string;
  longitude: string;
}

interface NlbStopsResponse {
  stops: NlbStopRow[];
}

export const nlbAdapter: StopSourceAdapter = {
  operator: "nlb",
  async fetchStops(ctx: CrawlContext): Promise<RawStop[]> {
    const routesResponse = await ctx.getJson<NlbRoutesResponse>(NLB_ROUTES_URL);
    const routeIds: string[] = [];
    const seenRouteIds = new Set<string>();
    for (const route of routesResponse.routes ?? []) {
      const id = String(route.routeId);
      if (!seenRouteIds.has(id)) {
        seenRouteIds.add(id);
        routeIds.push(id);
      }
    }

    const stopLists = await mapWithConcurrency(routeIds, ctx.concurrency, (routeId) =>
      ctx.getJson<NlbStopsResponse>(nlbStopListUrl(routeId)),
    );

    const seenStops = new Set<string>();
    const stops: RawStop[] = [];
    for (const response of stopLists) {
      for (const row of response.stops ?? []) {
        const stopId = String(row.stopId);
        if (seenStops.has(stopId)) continue;
        seenStops.add(stopId);
        stops.push({
          stopId,
          nameEn: row.stopName_e,
          nameTc: row.stopName_c,
          nameSc: row.stopName_s,
          lat: Number(row.latitude),
          lng: Number(row.longitude),
        });
      }
    }

    return stops.sort((a, b) => (a.stopId < b.stopId ? -1 : a.stopId > b.stopId ? 1 : 0));
  },
};

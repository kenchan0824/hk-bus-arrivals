// Tests for the GMB adapter: route-stop crawl, stop details fetched once
// per unique stop, disabled stops skipped, and cache reuse (including
// remembered disabled stops).

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StopDetailCache } from "../../../src/crawler/cache";
import { gmbAdapter } from "../../../src/crawler/adapters/gmb";
import type { CrawlContext } from "../../../src/crawler/adapters/types";

const ROUTES_URL = "https://data.etagmb.gov.hk/route";
const ROUTE_URL = "https://data.etagmb.gov.hk/route/HKI/1";
const routeStopUrl = (routeId: number, seq: number) =>
  `https://data.etagmb.gov.hk/route-stop/${routeId}/${seq}`;
const stopUrl = (stopId: number) => `https://data.etagmb.gov.hk/stop/${stopId}`;

const details: Record<number, { enabled: boolean; latitude: number; longitude: number }> = {
  201: { enabled: true, latitude: 22.1, longitude: 114.1 },
  202: { enabled: true, latitude: 22.2, longitude: 114.2 },
  203: { enabled: false, latitude: 22.3, longitude: 114.3 },
};

function createFetch(allowStopDetail: () => boolean) {
  const calls: string[] = [];
  const getJson = async <T>(url: string): Promise<T> => {
    calls.push(url);
    if (url === ROUTES_URL) {
      return { data: { routes: { HKI: ["1"], KLN: [] } } } as T;
    }
    if (url === ROUTE_URL) {
      return { data: [{ route_id: 100, directions: [{ route_seq: 1 }, { route_seq: 2 }] }] } as T;
    }
    if (url === routeStopUrl(100, 1)) {
      return {
        data: {
          route_stops: [
            { stop_id: 201, name_en: "Stop A", name_tc: "A", name_sc: "A" },
            { stop_id: 202, name_en: "Stop B" },
          ],
        },
      } as T;
    }
    if (url === routeStopUrl(100, 2)) {
      return {
        data: {
          route_stops: [
            { stop_id: 202, name_en: "Stop B" },
            { stop_id: 203, name_en: "Disabled" },
          ],
        },
      } as T;
    }
    for (const [id, detail] of Object.entries(details)) {
      if (url === stopUrl(Number(id))) {
        if (!allowStopDetail()) throw new Error(`Stop detail should be cached: ${url}`);
        return {
          data: {
            enabled: detail.enabled,
            coordinates: {
              wgs84: { latitude: detail.latitude, longitude: detail.longitude },
            },
          },
        } as T;
      }
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  return { calls, getJson };
}

describe("gmbAdapter", () => {
  it("crawls route-stops, fetches detail once per unique stop, and skips disabled stops", async () => {
    const { calls, getJson } = createFetch(() => true);
    const cache = new StopDetailCache(join(await mkdtemp(join(tmpdir(), "gmb-")), "cache.json"));
    const ctx: CrawlContext = { getJson, cache, concurrency: 2 };

    const result = await gmbAdapter.fetchStops(ctx);

    expect(gmbAdapter.operator).toBe("gmb");
    expect(calls.filter((url) => url === stopUrl(201))).toHaveLength(1);
    expect(calls.filter((url) => url === stopUrl(202))).toHaveLength(1);
    expect(calls.filter((url) => url === stopUrl(203))).toHaveLength(1);
    expect(result.map((s) => s.stopId)).toEqual(["201", "202"]);
    expect(result[0]).toEqual({
      stopId: "201",
      nameEn: "Stop A",
      nameTc: "A",
      nameSc: "A",
      lat: 22.1,
      lng: 114.1,
    });
    expect(result[1]).toEqual({
      stopId: "202",
      nameEn: "Stop B",
      nameTc: undefined,
      nameSc: undefined,
      lat: 22.2,
      lng: 114.2,
    });
  });

  it("reuses cached stop details, including disabled stops, without refetching", async () => {
    let allowDetect = true;
    const { getJson } = createFetch(() => allowDetect);
    const cache = new StopDetailCache(join(await mkdtemp(join(tmpdir(), "gmb-")), "cache.json"));
    const ctx: CrawlContext = { getJson, cache, concurrency: 2 };
    const first = await gmbAdapter.fetchStops(ctx);

    allowDetect = false;
    const second = await gmbAdapter.fetchStops(ctx);

    expect(second).toEqual(first);
  });
});

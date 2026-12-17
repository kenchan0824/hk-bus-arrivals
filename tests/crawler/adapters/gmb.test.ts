// Tests for the GMB adapter: route-stop crawl, stop details fetched once
// per unique stop, disabled stops skipped, and fresh names, coordinates,
// and enabled state fetched again on every crawl (no persistent cache).

import { describe, expect, it } from "vitest";
import { gmbAdapter } from "../../../src/crawler/adapters/gmb";
import type { CrawlContext } from "../../../src/crawler/adapters/types";

const ROUTES_URL = "https://data.etagmb.gov.hk/route";
const ROUTE_URL = "https://data.etagmb.gov.hk/route/HKI/1";
const routeStopUrl = (routeId: number, seq: number) =>
  `https://data.etagmb.gov.hk/route-stop/${routeId}/${seq}`;
const stopUrl = (stopId: number) => `https://data.etagmb.gov.hk/stop/${stopId}`;

interface GmbState {
  names: Record<number, { name_en: string; name_tc?: string; name_sc?: string }>;
  details: Record<number, { enabled: boolean; latitude: number; longitude: number }>;
}

function initialState(): GmbState {
  return {
    names: {
      201: { name_en: "Stop A", name_tc: "A", name_sc: "A" },
      202: { name_en: "Stop B" },
      203: { name_en: "Disabled" },
    },
    details: {
      201: { enabled: true, latitude: 22.1, longitude: 114.1 },
      202: { enabled: true, latitude: 22.2, longitude: 114.2 },
      203: { enabled: false, latitude: 22.3, longitude: 114.3 },
    },
  };
}

function createFetch(state: GmbState) {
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
            { stop_id: 201, ...state.names[201] },
            { stop_id: 202, ...state.names[202] },
          ],
        },
      } as T;
    }
    if (url === routeStopUrl(100, 2)) {
      return {
        data: {
          route_stops: [
            { stop_id: 202, ...state.names[202] },
            { stop_id: 203, ...state.names[203] },
          ],
        },
      } as T;
    }
    for (const [id, detail] of Object.entries(state.details)) {
      if (url === stopUrl(Number(id))) {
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
    const { calls, getJson } = createFetch(initialState());
    const ctx: CrawlContext = { getJson, concurrency: 2 };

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

  it("fetches fresh names, coordinates, and enabled state on every crawl", async () => {
    const state = initialState();
    const { calls, getJson } = createFetch(state);
    const ctx: CrawlContext = { getJson, concurrency: 2 };
    await gmbAdapter.fetchStops(ctx);

    state.names[201] = { ...state.names[201], name_en: "Stop A Renamed" };
    state.details[201] = { ...state.details[201], latitude: 22.15 };
    state.details[203] = { ...state.details[203], enabled: true };
    const second = await gmbAdapter.fetchStops(ctx);

    for (const id of [201, 202, 203]) {
      expect(calls.filter((url) => url === stopUrl(id))).toHaveLength(2);
    }
    expect(second.map((s) => s.stopId)).toEqual(["201", "202", "203"]);
    expect(second.find((stop) => stop.stopId === "201")).toMatchObject({
      nameEn: "Stop A Renamed",
      lat: 22.15,
    });
  });
});

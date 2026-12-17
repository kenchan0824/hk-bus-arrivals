// Tests for the Citybus adapter: route-stops fetched for both directions,
// each unique stop detail fetched once per crawl, and fresh stop details
// fetched again on every crawl (no persistent cache).

import { describe, expect, it } from "vitest";
import { ctbAdapter } from "../../../src/crawler/adapters/ctb";
import type { CrawlContext } from "../../../src/crawler/adapters/types";

const ROUTES_URL = "https://rt.data.gov.hk/v2/transport/citybus/route/CTB";
const routeStopUrl = (route: string, dir: "inbound" | "outbound") =>
  `https://rt.data.gov.hk/v2/transport/citybus/route-stop/CTB/${route}/${dir}`;
const stopUrl = (id: string) => `https://rt.data.gov.hk/v2/transport/citybus/stop/${id}`;

type StopDetail = { name_en: string; name_tc: string; name_sc: string; lat: string; long: string };

const stopDetails: Record<string, StopDetail> = {
  "002403": {
    name_en: "Happy Valley (Upper)",
    name_tc: "跑馬地 (上)",
    name_sc: "跑马地 (上)",
    lat: "22.264400182091",
    long: "114.18864188053",
  },
  "002402": {
    name_en: "Happy Valley (Lower)",
    name_tc: "跑馬地 (下)",
    name_sc: "跑马地 (下)",
    lat: "22.265",
    long: "114.189",
  },
  "009999": {
    name_en: "Causeway Bay",
    name_tc: "銅鑼灣",
    name_sc: "铜锣湾",
    lat: "22.280",
    long: "114.185",
  },
};

function createFetch(details: Record<string, StopDetail>) {
  const calls: string[] = [];
  const getJson = async <T>(url: string): Promise<T> => {
    calls.push(url);
    if (url === ROUTES_URL) {
      return { data: [{ route: "1" }, { route: "2" }] } as T;
    }
    const routeStops: Record<string, string[]> = {
      [routeStopUrl("1", "inbound")]: ["002403", "002402"],
      [routeStopUrl("1", "outbound")]: ["002402"],
      [routeStopUrl("2", "inbound")]: ["002402", "009999"],
      [routeStopUrl("2", "outbound")]: [],
    };
    if (url in routeStops) {
      return { data: routeStops[url].map((stop) => ({ stop })) } as T;
    }
    for (const [id, detail] of Object.entries(details)) {
      if (url === stopUrl(id)) {
        return { data: { stop: id, ...detail } } as T;
      }
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
  return { calls, getJson };
}

describe("ctbAdapter", () => {
  it("fetches all route-stops, then each unique stop detail once", async () => {
    const { calls, getJson } = createFetch(stopDetails);
    const ctx: CrawlContext = { getJson, concurrency: 2 };

    const result = await ctbAdapter.fetchStops(ctx);

    expect(ctbAdapter.operator).toBe("ctb");
    for (const route of ["1", "2"]) {
      for (const dir of ["inbound", "outbound"] as const) {
        expect(calls).toContain(routeStopUrl(route, dir));
      }
    }
    expect(calls.filter((url) => url === stopUrl("002403"))).toHaveLength(1);
    expect(calls.filter((url) => url === stopUrl("002402"))).toHaveLength(1);
    expect(calls.filter((url) => url === stopUrl("009999"))).toHaveLength(1);
    expect(result.map((s) => s.stopId)).toEqual(["002402", "002403", "009999"]);
    expect(result[0]).toMatchObject({
      stopId: "002402",
      nameEn: "Happy Valley (Lower)",
      nameTc: "跑馬地 (下)",
      nameSc: "跑马地 (下)",
      lat: 22.265,
      lng: 114.189,
    });
    expect(result[1]).toMatchObject({
      stopId: "002403",
      nameEn: "Happy Valley (Upper)",
      lat: 22.264400182091,
      lng: 114.18864188053,
    });
  });

  it("fetches fresh stop details on every crawl", async () => {
    const details = { ...stopDetails };
    const { calls, getJson } = createFetch(details);
    const ctx: CrawlContext = { getJson, concurrency: 2 };
    await ctbAdapter.fetchStops(ctx);

    details["002403"] = { ...details["002403"], name_en: "Happy Valley (Renamed)" };
    const second = await ctbAdapter.fetchStops(ctx);

    expect(calls.filter((url) => url === stopUrl("002403"))).toHaveLength(2);
    expect(second.find((stop) => stop.stopId === "002403")?.nameEn).toBe("Happy Valley (Renamed)");
  });
});

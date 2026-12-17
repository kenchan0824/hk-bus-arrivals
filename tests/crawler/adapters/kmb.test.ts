// Tests for the KMB bulk-stop-list adapter.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StopDetailCache } from "../../../src/crawler/cache";
import { kmbAdapter } from "../../../src/crawler/adapters/kmb";
import type { CrawlContext } from "../../../src/crawler/adapters/types";

describe("kmbAdapter", () => {
  it("maps the KMB bulk stop list", async () => {
    const requested: string[] = [];
    const getJson = async <T>(url: string): Promise<T> => {
      requested.push(url);
      if (url !== "https://data.etabus.gov.hk/v1/transport/kmb/stop") {
        throw new Error(`Unexpected URL: ${url}`);
      }
      return {
        data: [
          {
            stop: "S1",
            name_en: "Central",
            name_tc: "中環",
            name_sc: "中环",
            lat: "22.2819",
            long: "114.1582",
          },
          { stop: "S2", name_en: "Admiralty", lat: "22.2780", long: "114.1650" },
        ],
      } as T;
    };
    const cache = new StopDetailCache(join(await mkdtemp(join(tmpdir(), "kmb-")), "cache.json"));
    const ctx: CrawlContext = { getJson, cache, concurrency: 2 };

    const result = await kmbAdapter.fetchStops(ctx);

    expect(kmbAdapter.operator).toBe("kmb");
    expect(requested).toEqual(["https://data.etabus.gov.hk/v1/transport/kmb/stop"]);
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      stopId: "S1",
      nameEn: "Central",
      nameTc: "中環",
      nameSc: "中环",
      lat: 22.2819,
      lng: 114.1582,
    });
    expect(result[1].stopId).toBe("S2");
    expect(result[1].nameEn).toBe("Admiralty");
    expect(result[1].lat).toBe(22.278);
    expect(result[1].lng).toBe(114.165);
    expect(result[1].nameTc).toBeUndefined();
    expect(result[1].nameSc).toBeUndefined();
  });
});

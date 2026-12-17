// Tests for the NLB adapter: unique routes fetched once, shared stops
// deduped, coordinates parsed from strings.

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StopDetailCache } from "../../../src/crawler/cache";
import { nlbAdapter } from "../../../src/crawler/adapters/nlb";
import type { CrawlContext } from "../../../src/crawler/adapters/types";

const ROUTES_URL = "https://rt.data.gov.hk/v2/transport/nlb/route.php?action=list";
const stopListUrl = (routeId: number) =>
  `https://rt.data.gov.hk/v2/transport/nlb/stop.php?action=list&routeId=${routeId}`;

describe("nlbAdapter", () => {
  it("fetches each unique route once, dedupes shared stops, and parses coordinates", async () => {
    const calls: string[] = [];
    const getJson = async <T>(url: string): Promise<T> => {
      calls.push(url);
      if (url === ROUTES_URL) {
        return { routes: [{ routeId: 1 }, { routeId: 1 }, { routeId: 2 }] } as T;
      }
      if (url === stopListUrl(1)) {
        return {
          stops: [
            {
              stopId: 10,
              stopName_e: "Mui Wo",
              stopName_c: "梅窩",
              stopName_s: "梅窝",
              latitude: "22.26466400",
              longitude: "114.00155400",
            },
            {
              stopId: 11,
              stopName_e: "Shared",
              latitude: "22.25",
              longitude: "114.0",
            },
          ],
        } as T;
      }
      if (url === stopListUrl(2)) {
        return {
          stops: [
            {
              stopId: 11,
              stopName_e: "Shared duplicate",
              latitude: "22.25",
              longitude: "114.0",
            },
            {
              stopId: 12,
              stopName_e: "Tai O",
              stopName_c: "大澳",
              stopName_s: "大澳",
              latitude: "22.25253000",
              longitude: "113.86275300",
            },
          ],
        } as T;
      }
      throw new Error(`Unexpected URL: ${url}`);
    };
    const cache = new StopDetailCache(join(await mkdtemp(join(tmpdir(), "nlb-")), "cache.json"));
    const ctx: CrawlContext = { getJson, cache, concurrency: 2 };

    const result = await nlbAdapter.fetchStops(ctx);

    expect(nlbAdapter.operator).toBe("nlb");
    expect(calls.filter((url) => url === stopListUrl(1))).toHaveLength(1);
    expect(calls.filter((url) => url === stopListUrl(2))).toHaveLength(1);
    expect(result.map((s) => s.stopId)).toEqual(["10", "11", "12"]);
    expect(result[0]).toMatchObject({
      stopId: "10",
      nameEn: "Mui Wo",
      nameTc: "梅窩",
      nameSc: "梅窝",
      lat: 22.264664,
      lng: 114.001554,
    });
    expect(result[1].nameEn).toBe("Shared");
    expect(result[2]).toMatchObject({
      stopId: "12",
      nameEn: "Tai O",
      nameTc: "大澳",
      nameSc: "大澳",
      lat: 22.25253,
      lng: 113.862753,
    });
  });
});

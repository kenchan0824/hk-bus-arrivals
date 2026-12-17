// Tests for stop normalization: name trimming/fallback, coordinate
// rounding and validation, dedupe keeping first, skipped count, sorting,
// and no `id` field in output.

import { describe, expect, it } from "vitest";
import { normalizeStops } from "../../src/crawler/normalize";
import type { RawStop } from "../../src/crawler/adapters/types";
import { encodeGeohash } from "../../src/shared/geohash";

describe("normalizeStops", () => {
  it("trims names, rounds coordinates, and computes p7 geohash without an id field", () => {
    const raw: RawStop[] = [
      {
        stopId: "S1",
        nameEn: " Central ",
        nameTc: "中環",
        lat: 22.2819004,
        lng: 114.1582004,
      },
    ];

    const result = normalizeStops("kmb", raw);

    expect(result.skipped).toBe(0);
    expect(result.stops).toEqual([
      {
        operator: "kmb",
        stopId: "S1",
        nameEn: "Central",
        nameTc: "中環",
        lat: 22.2819,
        lng: 114.1582,
        geohash: encodeGeohash(22.2819, 114.1582, 7),
      },
    ]);
    expect("id" in result.stops[0]).toBe(false);
  });

  it("dedupes by stopId keeping the first occurrence without counting it as skipped", () => {
    const raw: RawStop[] = [
      { stopId: "S1", nameEn: "First", lat: 22.1, lng: 114.1 },
      { stopId: "S1", nameEn: "Second", lat: 22.2, lng: 114.2 },
    ];

    const result = normalizeStops("kmb", raw);

    expect(result.stops).toHaveLength(1);
    expect(result.stops[0].nameEn).toBe("First");
    expect(result.skipped).toBe(0);
  });

  it("drops invalid rows and reports skipped count", () => {
    const raw: RawStop[] = [
      { stopId: "BAD_LAT", nameEn: "A", lat: 91, lng: 114 },
      { stopId: "BAD_LNG", nameEn: "B", lat: 22, lng: -181 },
      { stopId: "NAN_LAT", nameEn: "C", lat: Number.NaN, lng: 114 },
      { stopId: "   ", nameEn: "D", lat: 22, lng: 114 },
      { stopId: "NO_NAME", nameEn: "   ", nameTc: " ", nameSc: "", lat: 22, lng: 114 },
      { stopId: "MISSING_NAME", nameEn: "", lat: 22, lng: 114 },
    ];

    const result = normalizeStops("ctb", raw);

    expect(result.stops).toEqual([]);
    expect(result.skipped).toBe(6);
  });

  it("falls back to nameTc when nameEn is blank and keeps only non-empty Chinese names", () => {
    const raw: RawStop[] = [
      { stopId: "B", nameEn: "  ", nameTc: " 中環 ", nameSc: "   ", lat: 22.1, lng: 114.1 },
      { stopId: "A", nameEn: "Alpha", nameTc: "  ", lat: 22.2, lng: 114.2 },
    ];

    const result = normalizeStops("kmb", raw);

    expect(result.stops.map((s) => s.stopId)).toEqual(["A", "B"]);
    expect(result.stops[0].nameEn).toBe("Alpha");
    expect(result.stops[0].nameTc).toBeUndefined();
    expect(result.stops[1].nameEn).toBe("中環");
    expect(result.stops[1].nameTc).toBe("中環");
    expect(result.stops[1].nameSc).toBeUndefined();
  });
});

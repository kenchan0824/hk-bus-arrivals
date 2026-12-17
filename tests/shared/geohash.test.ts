// Tests for the shared geohash encoder: p7 default, arbitrary precision,
// and known Hong Kong coordinates.

import { describe, expect, it } from "vitest";
import { encodeGeohash } from "../../src/shared/geohash";

describe("encodeGeohash", () => {
  it("encodes Central, Hong Kong at p7 by default", () => {
    expect(encodeGeohash(22.2783, 114.1747)).toBe("wecnwpe");
  });

  it("supports requested precision", () => {
    expect(encodeGeohash(22.2783, 114.1747, 5)).toBe("wecnw");
    expect(encodeGeohash(22.2783, 114.1747, 6)).toBe("wecnwp");
    expect(encodeGeohash(22.2783, 114.1747, 8)).toBe("wecnwpek");
  });
});

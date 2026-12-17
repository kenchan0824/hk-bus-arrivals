// Tests for CLI argument parsing: defaults, overrides, operator
// validation, positive-integer flags, and --help.

import { describe, expect, it } from "vitest";
import { parseArgs } from "../../src/crawler/cli";

describe("parseArgs", () => {
  it("returns the defaults", () => {
    expect(parseArgs([])).toEqual({
      outDir: "public/stops",
      cachePath: ".cache/stops-details.json",
      operators: ["kmb", "ctb", "nlb", "gmb"],
      concurrency: 4,
      operatorConcurrency: 4,
      help: false,
    });
  });

  it("parses overrides and preserves operator order", () => {
    expect(
      parseArgs([
        "--out",
        "dist/stops",
        "--operators",
        "nlb,kmb",
        "--concurrency",
        "6",
        "--operator-concurrency",
        "2",
      ]),
    ).toEqual({
      outDir: "dist/stops",
      cachePath: ".cache/stops-details.json",
      operators: ["nlb", "kmb"],
      concurrency: 6,
      operatorConcurrency: 2,
      help: false,
    });
  });

  it("accepts a custom cache path", () => {
    expect(parseArgs(["--cache", "tmp/cache.json"]).cachePath).toBe("tmp/cache.json");
  });

  it("rejects unknown operators", () => {
    expect(() => parseArgs(["--operators", "kmb,unknown"])).toThrow(/Unknown operator/);
  });

  it("rejects invalid concurrency values and unknown flags", () => {
    expect(() => parseArgs(["--concurrency", "0"])).toThrow();
    expect(() => parseArgs(["--concurrency", "abc"])).toThrow();
    expect(() => parseArgs(["--operator-concurrency", "1.5"])).toThrow();
    expect(() => parseArgs(["--nope"])).toThrow();
    expect(() => parseArgs(["--out"])).toThrow();
  });

  it("sets help when --help is passed", () => {
    expect(parseArgs(["--help"])).toMatchObject({
      help: true,
      outDir: "public/stops",
      cachePath: ".cache/stops-details.json",
      operators: ["kmb", "ctb", "nlb", "gmb"],
      concurrency: 4,
      operatorConcurrency: 4,
    });
  });
});

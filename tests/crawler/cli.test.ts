// Tests for CLI argument parsing: output directory default/override,
// rejection of removed crawl-selection and concurrency flags, unknown
// flags, and --help.

import { describe, expect, it } from "vitest";
import { parseArgs } from "../../src/crawler/cli";

describe("parseArgs", () => {
  it("returns the defaults", () => {
    expect(parseArgs([])).toEqual({ outDir: "public/stops", help: false });
  });

  it("parses --out", () => {
    expect(parseArgs(["--out", "dist/stops"])).toEqual({
      outDir: "dist/stops",
      help: false,
    });
    expect(parseArgs(["--out=dist/stops"])).toEqual({
      outDir: "dist/stops",
      help: false,
    });
  });

  it("rejects removed crawl-selection and concurrency flags", () => {
    expect(() => parseArgs(["--cache", "tmp/cache.json"])).toThrow(/Unknown flag/);
    expect(() => parseArgs(["--operators", "nlb,kmb"])).toThrow(/Unknown flag/);
    expect(() => parseArgs(["--concurrency", "6"])).toThrow(/Unknown flag/);
    expect(() => parseArgs(["--operator-concurrency", "2"])).toThrow(/Unknown flag/);
  });

  it("rejects unknown flags and missing values", () => {
    expect(() => parseArgs(["--nope"])).toThrow();
    expect(() => parseArgs(["--out"])).toThrow();
    expect(() => parseArgs(["unexpected"])).toThrow();
  });

  it("sets help when --help is passed", () => {
    expect(parseArgs(["--help"])).toEqual({ outDir: "public/stops", help: true });
  });
});

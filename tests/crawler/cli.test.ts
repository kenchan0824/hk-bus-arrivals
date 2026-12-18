// Tests for CLI argument parsing: output directory default/override,
// operator selection, rejection of removed concurrency flags, unknown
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
  });

  it("parses comma-separated --ops", () => {
    expect(parseArgs(["--ops", "nlb,kmb"])).toEqual({
      outDir: "public/stops",
      operators: ["nlb", "kmb"],
      help: false,
    });
    expect(parseArgs(["--ops", " ctb , gmb "])).toEqual({
      outDir: "public/stops",
      operators: ["ctb", "gmb"],
      help: false,
    });
  });

  it("deduplicates --ops while preserving order", () => {
    expect(parseArgs(["--ops", "kmb,nlb,kmb"])).toEqual({
      outDir: "public/stops",
      operators: ["kmb", "nlb"],
      help: false,
    });
  });

  it("rejects missing, empty, and unknown --ops values", () => {
    expect(() => parseArgs(["--ops"])).toThrow(/Missing value for --ops/);
    expect(() => parseArgs(["--ops", ""])).toThrow(/No operators specified/);
    expect(() => parseArgs(["--ops", "kmb,"])).toThrow(/Unknown operator: /);
    expect(() => parseArgs(["--ops", "kmb,bogus"])).toThrow(/Unknown operator: bogus/);
  });

  it("rejects removed concurrency flags and other unknown flags", () => {
    expect(() => parseArgs(["--cache", "tmp/cache.json"])).toThrow(/Unknown flag/);
    expect(() => parseArgs(["--concurrency", "6"])).toThrow(/Unknown flag/);
    expect(() => parseArgs(["--operator-concurrency", "2"])).toThrow(/Unknown flag/);
  });

  it("rejects unknown flags, inline values, and missing values", () => {
    expect(() => parseArgs(["--nope"])).toThrow();
    expect(() => parseArgs(["--out=dist/stops"])).toThrow();
    expect(() => parseArgs(["--out"])).toThrow();
    expect(() => parseArgs(["unexpected"])).toThrow();
  });

  it("sets help when --help is passed", () => {
    expect(parseArgs(["--help"])).toEqual({ outDir: "public/stops", help: true });
  });
});

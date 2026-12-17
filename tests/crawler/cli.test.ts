// Tests for CLI argument parsing: defaults, overrides, operator
// validation, positive-integer flags, removed --cache flag, and --help.

import { describe, expect, it } from "vitest";
import { parseArgs } from "../../src/crawler/cli";

describe("parseArgs", () => {
  it("returns the defaults", () => {
    expect(parseArgs([])).toEqual({
      outDir: "public/stops",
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
      operators: ["nlb", "kmb"],
      concurrency: 6,
      operatorConcurrency: 2,
      help: false,
    });
  });

  it("rejects the removed --cache flag", () => {
    expect(() => parseArgs(["--cache", "tmp/cache.json"])).toThrow(/Unknown flag/);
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
      operators: ["kmb", "ctb", "nlb", "gmb"],
      concurrency: 4,
      operatorConcurrency: 4,
    });
  });
});

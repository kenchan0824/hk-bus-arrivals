// Tests for the crawl orchestrator: parallel operator execution with
// ordered outcomes, operatorConcurrency limits, failure isolation with
// previous manifest entries preserved, empty results treated as failures,
// and operator selection.

import { access, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { crawlAndPublish } from "../../src/crawler/crawler";
import { writeSnapshot } from "../../src/crawler/snapshot";
import type { RawStop, StopSourceAdapter } from "../../src/crawler/adapters/types";
import type { Operator, Stop } from "../../src/shared/types";

function rawStop(operator: Operator, stopId: string, nameEn = `${operator}-${stopId}`): RawStop {
  const offset = operator === "kmb" ? 0 : operator === "ctb" ? 0.001 : operator === "nlb" ? 0.002 : 0.003;
  return { stopId, nameEn, lat: 22.28 + offset, lng: 114.15 + offset };
}

function makeStop(operator: Operator, stopId: string, nameEn = `${operator}-${stopId}`): Stop {
  const offset = operator === "kmb" ? 0 : operator === "ctb" ? 0.001 : operator === "nlb" ? 0.002 : 0.003;
  return {
    operator,
    stopId,
    nameEn,
    lat: 22.28 + offset,
    lng: 114.15 + offset,
    geohash: "wecnwpe",
  };
}

async function tempOutDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "stops-crawl-"));
  return join(dir, "out");
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("crawlAndPublish", () => {
  it("crawls all requested operators and publishes their snapshot files", async () => {
    const outDir = await tempOutDir();
    const calls: Operator[] = [];
    const fakeAdapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        calls.push(operator);
        return [rawStop(operator, "1"), rawStop(operator, "2")];
      },
    });
    const operators: Operator[] = ["kmb", "ctb", "nlb", "gmb"];
    const adapters = Object.fromEntries(operators.map((op) => [op, fakeAdapter(op)])) as Record<
      Operator,
      StopSourceAdapter
    >;

    const summary = await crawlAndPublish({ outDir, operators, adapters });

    expect(calls.sort()).toEqual([...operators].sort());
    expect(summary.outcomes).toEqual([
      expect.objectContaining({ operator: "kmb", ok: true, count: 2 }),
      expect.objectContaining({ operator: "ctb", ok: true, count: 2 }),
      expect.objectContaining({ operator: "nlb", ok: true, count: 2 }),
      expect.objectContaining({ operator: "gmb", ok: true, count: 2 }),
    ]);
    for (const operator of operators) {
      const entry = summary.manifest[operator];
      expect(entry).toBeDefined();
      if (!entry) continue;
      expect(entry.count).toBe(2);
      expect(summary.outcomes.find((o) => o.operator === operator)).toMatchObject({
        ok: true,
        sha256: entry.sha256,
      });
      expect(await exists(join(outDir, `${operator}.json`))).toBe(true);
    }
  });

  it("runs operators in parallel by default and preserves requested outcome order", async () => {
    const outDir = await tempOutDir();
    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const barrierAdapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        started += 1;
        if (started === 2) release();
        await withTimeout(gate, 500, "adapters did not run in parallel");
        return [rawStop(operator, "1")];
      },
    });

    const summary = await crawlAndPublish({
      outDir,
      operators: ["ctb", "kmb"],
      adapters: { ctb: barrierAdapter("ctb"), kmb: barrierAdapter("kmb") },
    });

    expect(started).toBe(2);
    expect(summary.outcomes.map((outcome) => outcome.operator)).toEqual(["ctb", "kmb"]);
    expect(summary.outcomes.every((outcome) => outcome.ok)).toBe(true);
  });

  it("serializes operators when operatorConcurrency is 1", async () => {
    const outDir = await tempOutDir();
    const events: string[] = [];
    const sequentialAdapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        events.push(`start:${operator}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
        events.push(`end:${operator}`);
        return [rawStop(operator, "1")];
      },
    });

    const summary = await crawlAndPublish({
      outDir,
      operators: ["kmb", "ctb"],
      operatorConcurrency: 1,
      adapters: { kmb: sequentialAdapter("kmb"), ctb: sequentialAdapter("ctb") },
    });

    expect(summary.outcomes.every((outcome) => outcome.ok)).toBe(true);
    expect(events).toEqual(["start:kmb", "end:kmb", "start:ctb", "end:ctb"]);
  });

  it("keeps a failed operator's previous entry while publishing successful siblings", async () => {
    const outDir = await tempOutDir();
    const seed = await writeSnapshot(
      outDir,
      {
        kmb: [makeStop("kmb", "old")],
        ctb: [makeStop("ctb", "old")],
        nlb: [makeStop("nlb", "old")],
      },
      new Date("2026-12-16T00:00:00Z"),
    );
    const kmbAdapter: StopSourceAdapter = {
      operator: "kmb",
      async fetchStops() {
        return [rawStop("kmb", "1", "new one"), rawStop("kmb", "2", "new two")];
      },
    };
    const ctbAdapter: StopSourceAdapter = {
      operator: "ctb",
      async fetchStops() {
        throw new Error("ctb exploded");
      },
    };

    const summary = await crawlAndPublish({
      outDir,
      operators: ["kmb", "ctb"],
      adapters: { kmb: kmbAdapter, ctb: ctbAdapter },
      now: () => new Date("2026-12-17T00:00:00Z"),
    });

    expect(summary.outcomes).toEqual([
      expect.objectContaining({ operator: "kmb", ok: true, count: 2 }),
      { operator: "ctb", ok: false, error: "ctb exploded" },
    ]);
    expect(summary.manifest.kmb?.updatedAt).toBe("2026-12-17T00:00:00.000Z");
    expect(summary.manifest.kmb?.sha256).not.toBe(seed.kmb?.sha256);
    expect(summary.manifest.kmb?.count).toBe(2);
    expect(summary.manifest.ctb).toEqual(seed.ctb);
    expect(summary.manifest.nlb).toEqual(seed.nlb);
  });

  it("treats an empty stop list as a failure and preserves the previous entry", async () => {
    const outDir = await tempOutDir();
    const seed = await writeSnapshot(
      outDir,
      { gmb: [makeStop("gmb", "old")] },
      new Date("2026-12-16T00:00:00Z"),
    );
    const emptyAdapter: StopSourceAdapter = {
      operator: "gmb",
      async fetchStops() {
        return [];
      },
    };

    const summary = await crawlAndPublish({
      outDir,
      operators: ["gmb"],
      adapters: { gmb: emptyAdapter },
    });

    expect(summary.outcomes).toEqual([
      { operator: "gmb", ok: false, error: "No stops returned" },
    ]);
    expect(summary.manifest.gmb).toEqual(seed.gmb);
  });

  it("fails an operator when its stop count drops by more than 10 from the manifest", async () => {
    const outDir = await tempOutDir();
    const oldStops = Array.from({ length: 12 }, (_, i) => makeStop("kmb", `old-${i}`));
    const seed = await writeSnapshot(outDir, { kmb: oldStops }, new Date("2026-12-16T00:00:00Z"));
    const adapter: StopSourceAdapter = {
      operator: "kmb",
      async fetchStops() {
        return [rawStop("kmb", "new-1")];
      },
    };

    const summary = await crawlAndPublish({
      outDir,
      operators: ["kmb"],
      adapters: { kmb: adapter },
    });

    expect(summary.outcomes).toEqual([
      { operator: "kmb", ok: false, error: "Stop count dropped from 12 to 1" },
    ]);
    expect(summary.manifest.kmb).toEqual(seed.kmb);
  });

  it("allows a stop count drop of 10 from the manifest", async () => {
    const outDir = await tempOutDir();
    const oldStops = Array.from({ length: 12 }, (_, i) => makeStop("kmb", `old-${i}`));
    await writeSnapshot(outDir, { kmb: oldStops }, new Date("2026-12-16T00:00:00Z"));
    const adapter: StopSourceAdapter = {
      operator: "kmb",
      async fetchStops() {
        return [rawStop("kmb", "new-1"), rawStop("kmb", "new-2")];
      },
    };

    const summary = await crawlAndPublish({
      outDir,
      operators: ["kmb"],
      adapters: { kmb: adapter },
    });

    expect(summary.outcomes).toEqual([
      expect.objectContaining({ operator: "kmb", ok: true, count: 2 }),
    ]);
  });

  it("runs only the requested operators", async () => {
    const outDir = await tempOutDir();
    const calls: Operator[] = [];
    const makeAdapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        calls.push(operator);
        return [rawStop(operator, "1")];
      },
    });

    const summary = await crawlAndPublish({
      outDir,
      operators: ["kmb"],
      adapters: {
        kmb: makeAdapter("kmb"),
        ctb: makeAdapter("ctb"),
        nlb: makeAdapter("nlb"),
        gmb: makeAdapter("gmb"),
      },
    });

    expect(calls).toEqual(["kmb"]);
    expect(summary.outcomes).toEqual([
      expect.objectContaining({ operator: "kmb", ok: true, count: 1 }),
    ]);
    expect(Object.keys(summary.manifest)).toEqual(["kmb"]);
  });
});

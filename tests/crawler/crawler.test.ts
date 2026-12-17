// Tests for the crawl orchestrator: parallel operator execution with
// ordered outcomes, operatorConcurrency limits, failure isolation with
// previous manifest entries preserved, empty results treated as failures,
// single cache save, and operator selection.

import { access, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StopDetailCache, type StopDetails } from "../../src/crawler/cache";
import { crawlAndPublish } from "../../src/crawler/crawler";
import { writeSnapshot } from "../../src/crawler/snapshot";
import type { CrawlContext, RawStop, StopSourceAdapter } from "../../src/crawler/adapters/types";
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

async function tempPaths(): Promise<{ outDir: string; cachePath: string }> {
  const dir = await mkdtemp(join(tmpdir(), "stops-crawl-"));
  return { outDir: join(dir, "out"), cachePath: join(dir, "cache", "details.json") };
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
    const { outDir, cachePath } = await tempPaths();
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

    const summary = await crawlAndPublish({ outDir, cachePath, operators, adapters });

    expect(calls.sort()).toEqual([...operators].sort());
    expect(summary.outcomes).toEqual([
      expect.objectContaining({ operator: "kmb", ok: true, count: 2 }),
      expect.objectContaining({ operator: "ctb", ok: true, count: 2 }),
      expect.objectContaining({ operator: "nlb", ok: true, count: 2 }),
      expect.objectContaining({ operator: "gmb", ok: true, count: 2 }),
    ]);
    for (const operator of operators) {
      const entry = summary.manifest.operators[operator];
      expect(entry).toBeDefined();
      if (!entry) continue;
      expect(entry.count).toBe(2);
      expect(summary.outcomes.find((o) => o.operator === operator)).toMatchObject({
        ok: true,
        version: entry.version,
      });
      expect(await exists(join(outDir, entry.url))).toBe(true);
    }
    expect(await exists(cachePath)).toBe(true);
  });

  it("runs operators in parallel by default and preserves requested outcome order", async () => {
    const { outDir, cachePath } = await tempPaths();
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
      cachePath,
      operators: ["ctb", "kmb"],
      adapters: { ctb: barrierAdapter("ctb"), kmb: barrierAdapter("kmb") },
    });

    expect(started).toBe(2);
    expect(summary.outcomes.map((outcome) => outcome.operator)).toEqual(["ctb", "kmb"]);
    expect(summary.outcomes.every((outcome) => outcome.ok)).toBe(true);
  });

  it("serializes operators when operatorConcurrency is 1", async () => {
    const { outDir, cachePath } = await tempPaths();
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
      cachePath,
      operators: ["kmb", "ctb"],
      operatorConcurrency: 1,
      adapters: { kmb: sequentialAdapter("kmb"), ctb: sequentialAdapter("ctb") },
    });

    expect(summary.outcomes.every((outcome) => outcome.ok)).toBe(true);
    expect(events).toEqual(["start:kmb", "end:kmb", "start:ctb", "end:ctb"]);
  });

  it("keeps a failed operator's previous entry while publishing successful siblings", async () => {
    const { outDir, cachePath } = await tempPaths();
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
      cachePath,
      operators: ["kmb", "ctb"],
      adapters: { kmb: kmbAdapter, ctb: ctbAdapter },
      now: () => new Date("2026-12-17T00:00:00Z"),
    });

    expect(summary.outcomes).toEqual([
      expect.objectContaining({ operator: "kmb", ok: true, count: 2 }),
      { operator: "ctb", ok: false, error: "ctb exploded" },
    ]);
    expect(summary.manifest.updatedAt).toBe("2026-12-17T00:00:00.000Z");
    expect(summary.manifest.operators.kmb?.version).not.toBe(seed.operators.kmb?.version);
    expect(summary.manifest.operators.kmb?.count).toBe(2);
    expect(summary.manifest.operators.ctb).toEqual(seed.operators.ctb);
    expect(summary.manifest.operators.nlb).toEqual(seed.operators.nlb);
  });

  it("treats an empty stop list as a failure and preserves the previous entry", async () => {
    const { outDir, cachePath } = await tempPaths();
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
      cachePath,
      operators: ["gmb"],
      adapters: { gmb: emptyAdapter },
    });

    expect(summary.outcomes).toEqual([
      { operator: "gmb", ok: false, error: "No stops returned" },
    ]);
    expect(summary.manifest.operators.gmb).toEqual(seed.operators.gmb);
  });

  it("saves the shared cache exactly once after all workers settle", async () => {
    const { outDir, cachePath } = await tempPaths();
    const events: string[] = [];
    const originalSave = StopDetailCache.prototype.save;
    const cacheSpy = vi
      .spyOn(StopDetailCache.prototype, "save")
      .mockImplementation(async function (this: StopDetailCache) {
        events.push("save");
        return originalSave.call(this);
      });

    const ctbDetails: StopDetails = { nameEn: "CTB stop", lat: 22.2644, lng: 114.1886 };
    const gmbDetails: StopDetails = { nameEn: "GMB stop", lat: 22.27, lng: 114.19 };
    const ctbAdapter: StopSourceAdapter = {
      operator: "ctb",
      async fetchStops(ctx: CrawlContext) {
        ctx.cache.set("ctb", "002403", ctbDetails);
        events.push("ctb:done");
        return [rawStop("ctb", "002403", "CTB stop")];
      },
    };
    const gmbAdapter: StopSourceAdapter = {
      operator: "gmb",
      async fetchStops(ctx: CrawlContext) {
        ctx.cache.set("gmb", "201", gmbDetails);
        events.push("gmb:done");
        return [rawStop("gmb", "201", "GMB stop")];
      },
    };
    const failingAdapter: StopSourceAdapter = {
      operator: "kmb",
      async fetchStops() {
        throw new Error("kmb down");
      },
    };

    const summary = await crawlAndPublish({
      outDir,
      cachePath,
      operators: ["ctb", "gmb", "kmb"],
      adapters: { ctb: ctbAdapter, gmb: gmbAdapter, kmb: failingAdapter },
    });

    expect(summary.outcomes.map((outcome) => outcome.ok)).toEqual([true, true, false]);
    expect(cacheSpy).toHaveBeenCalledTimes(1);
    expect(events[events.length - 1]).toBe("save");
    expect(events.slice(0, 2).sort()).toEqual(["ctb:done", "gmb:done"]);
    expect(await exists(`${cachePath}.tmp`)).toBe(false);

    const reloaded = new StopDetailCache(cachePath);
    await reloaded.load();
    expect(reloaded.get("ctb", "002403")).toEqual(ctbDetails);
    expect(reloaded.get("gmb", "201")).toEqual(gmbDetails);
  });

  it("runs only the requested operators", async () => {
    const { outDir, cachePath } = await tempPaths();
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
      cachePath,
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
    expect(Object.keys(summary.manifest.operators)).toEqual(["kmb"]);
  });
});

// Tests for the crawl orchestrator: parallel execution of all operators
// with fixed ordered outcomes, per-operator request concurrency defaults,
// failure isolation with previous manifest entries preserved, and empty
// results treated as failures.

import { access, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { crawlAndPublish } from "../../src/crawler/crawler";
import { buildStopFile, readManifest, writeSnapshot } from "../../src/crawler/snapshot";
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

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("crawlAndPublish", () => {
  it("crawls all operators and publishes their snapshot files", async () => {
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

    const summary = await crawlAndPublish({ outDir, adapters });

    expect(calls.sort()).toEqual([...operators].sort());
    expect(summary.outcomes).toEqual([
      expect.objectContaining({ operator: "gmb", ok: true, count: 2 }),
      expect.objectContaining({ operator: "ctb", ok: true, count: 2 }),
      expect.objectContaining({ operator: "nlb", ok: true, count: 2 }),
      expect.objectContaining({ operator: "kmb", ok: true, count: 2 }),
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

  it("crawls only the selected operators when operators is provided", async () => {
    const outDir = await tempOutDir();
    const calls: Operator[] = [];
    const adapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        calls.push(operator);
        return [rawStop(operator, "1")];
      },
    });

    const summary = await crawlAndPublish({
      outDir,
      operators: ["kmb", "nlb"],
      adapters: {
        kmb: adapter("kmb"),
        ctb: adapter("ctb"),
        nlb: adapter("nlb"),
        gmb: adapter("gmb"),
      },
    });

    expect(calls.sort()).toEqual(["kmb", "nlb"]);
    expect(summary.outcomes.map((outcome) => outcome.operator)).toEqual(["nlb", "kmb"]);
    expect(summary.manifest.kmb).toBeDefined();
    expect(summary.manifest.nlb).toBeDefined();
    expect(summary.manifest.ctb).toBeUndefined();
    expect(summary.manifest.gmb).toBeUndefined();
    expect(await exists(join(outDir, "kmb.json"))).toBe(true);
    expect(await exists(join(outDir, "nlb.json"))).toBe(true);
    expect(await exists(join(outDir, "ctb.json"))).toBe(false);
    expect(await exists(join(outDir, "gmb.json"))).toBe(false);
  });

  it("publishes each operator's snapshot and manifest as soon as its stops are fetched", async () => {
    const outDir = await tempOutDir();
    let releaseCtb!: () => void;
    const ctbGate = new Promise<void>((resolve) => {
      releaseCtb = resolve;
    });
    const adapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        if (operator === "ctb") {
          await withTimeout(ctbGate, 1000, "ctb was not released");
        }
        return [rawStop(operator, "1")];
      },
    });

    const crawl = crawlAndPublish({
      outDir,
      adapters: {
        kmb: adapter("kmb"),
        ctb: adapter("ctb"),
        nlb: adapter("nlb"),
        gmb: adapter("gmb"),
      },
    });

    const deadline = Date.now() + 500;
    let kmbPublished = false;
    while (Date.now() < deadline) {
      const manifest = await readManifest(outDir);
      if (manifest?.kmb?.count === 1 && (await exists(join(outDir, "kmb.json")))) {
        kmbPublished = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    releaseCtb();
    const summary = await crawl;

    expect(kmbPublished).toBe(true);
    expect(summary.manifest.kmb).toMatchObject({ count: 1 });
    expect(summary.manifest.ctb).toMatchObject({ count: 1 });
  });

  it("skips publishing an operator when its content hash matches the previous manifest", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    const outDir = await tempOutDir();
    const adapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        return [rawStop(operator, "1")];
      },
    });
    const adapters = {
      kmb: adapter("kmb"),
      ctb: adapter("ctb"),
      nlb: adapter("nlb"),
      gmb: adapter("gmb"),
    };
    const first = await crawlAndPublish({ outDir, adapters });
    vi.setSystemTime(new Date("2026-12-18T00:00:00Z"));
    vi.mocked(console.log).mockClear();
    const second = await crawlAndPublish({ outDir, adapters });

    expect(second.outcomes.every((outcome) => outcome.ok)).toBe(true);
    expect(second.manifest).toEqual(first.manifest);
    expect((await readManifest(outDir))).toEqual(first.manifest);
    const lines = vi.mocked(console.log).mock.calls.map((call) => String(call[0]));
    expect(lines.some((line) => /^kmb ok: 1 stops, unchanged in \d+\.\d+s$/.test(line))).toBe(true);
  });

  it("logs operator start and completion with result, stops, and elapsed time", async () => {
    const outDir = await tempOutDir();
    const adapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        return [rawStop(operator, "1"), rawStop(operator, "2")];
      },
    });
    const failingAdapter: StopSourceAdapter = {
      operator: "ctb",
      async fetchStops() {
        throw new Error("ctb exploded");
      },
    };
    const log = vi.mocked(console.log);

    await crawlAndPublish({
      outDir,
      adapters: {
        kmb: adapter("kmb"),
        ctb: failingAdapter,
        nlb: adapter("nlb"),
        gmb: adapter("gmb"),
      },
    });

    const lines = log.mock.calls.map((call) => String(call[0]));
    expect(lines).toContain("kmb started (1 threads)...");
    expect(lines).toContain("ctb started (8 threads)...");
    expect(lines).toContain("nlb started (4 threads)...");
    expect(lines).toContain("gmb started (8 threads)...");
    expect(lines.some((line) => /^kmb ok: 2 stops, updated in \d+\.\d+s$/.test(line))).toBe(true);
    expect(lines.some((line) => /^ctb failed: ctb exploded \(0 stops in \d+\.\d+s\)$/.test(line))).toBe(
      true,
    );
  });

  it("runs all operators in parallel and preserves fixed outcome order", async () => {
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
    const operators: Operator[] = ["kmb", "ctb", "nlb", "gmb"];
    const adapters = Object.fromEntries(
      operators.map((op) => [op, barrierAdapter(op)]),
    ) as Record<Operator, StopSourceAdapter>;

    const summary = await crawlAndPublish({ outDir, adapters });

    expect(started).toBe(4);
    expect(summary.outcomes.map((outcome) => outcome.operator)).toEqual([
      "gmb",
      "ctb",
      "nlb",
      "kmb",
    ]);
    expect(summary.outcomes.every((outcome) => outcome.ok)).toBe(true);
  });

  it("keeps a failed operator's previous entry while publishing successful siblings", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T00:00:00Z"));
    const outDir = await tempOutDir();
    await writeSnapshot(outDir, "kmb", buildStopFile("kmb", [makeStop("kmb", "old")]));
    await writeSnapshot(outDir, "ctb", buildStopFile("ctb", [makeStop("ctb", "old")]));
    const seed = await writeSnapshot(
      outDir,
      "nlb",
      buildStopFile("nlb", [makeStop("nlb", "old")]),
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
    const okAdapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        return [rawStop(operator, "old")];
      },
    });

    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    const summary = await crawlAndPublish({
      outDir,
      adapters: {
        kmb: kmbAdapter,
        ctb: ctbAdapter,
        nlb: okAdapter("nlb"),
        gmb: okAdapter("gmb"),
      },
    });

    expect(summary.outcomes).toEqual([
      expect.objectContaining({ operator: "gmb", ok: true, count: 1 }),
      { operator: "ctb", ok: false, error: "ctb exploded" },
      expect.objectContaining({ operator: "nlb", ok: true, count: 1 }),
      expect.objectContaining({ operator: "kmb", ok: true, count: 2 }),
    ]);
    expect(summary.manifest.kmb?.updatedAt).toBe("2026-12-17T00:00:00.000Z");
    expect(summary.manifest.kmb?.sha256).not.toBe(seed.kmb?.sha256);
    expect(summary.manifest.kmb?.count).toBe(2);
    expect(summary.manifest.ctb).toEqual(seed.ctb);
  });

  it("treats an empty stop list as a failure and preserves the previous entry", async () => {
    const outDir = await tempOutDir();
    const seed = await writeSnapshot(
      outDir,
      "gmb",
      buildStopFile("gmb", [makeStop("gmb", "old")]),
    );
    const emptyAdapter: StopSourceAdapter = {
      operator: "gmb",
      async fetchStops() {
        return [];
      },
    };
    const okAdapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        return [rawStop(operator, "1")];
      },
    });

    const summary = await crawlAndPublish({
      outDir,
      adapters: {
        kmb: okAdapter("kmb"),
        ctb: okAdapter("ctb"),
        nlb: okAdapter("nlb"),
        gmb: emptyAdapter,
      },
    });

    expect(summary.outcomes).toEqual([
      { operator: "gmb", ok: false, error: "No stops returned" },
      expect.objectContaining({ operator: "ctb", ok: true }),
      expect.objectContaining({ operator: "nlb", ok: true }),
      expect.objectContaining({ operator: "kmb", ok: true }),
    ]);
    expect(summary.manifest.gmb).toEqual(seed.gmb);
  });

  it("fails an operator when its stop count drops by more than 10 from the manifest", async () => {
    const outDir = await tempOutDir();
    const oldStops = Array.from({ length: 12 }, (_, i) => makeStop("kmb", `old-${i}`));
    const seed = await writeSnapshot(outDir, "kmb", buildStopFile("kmb", oldStops));
    const adapter: StopSourceAdapter = {
      operator: "kmb",
      async fetchStops() {
        return [rawStop("kmb", "new-1")];
      },
    };
    const okAdapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        return [rawStop(operator, "1")];
      },
    });

    const summary = await crawlAndPublish({
      outDir,
      adapters: {
        kmb: adapter,
        ctb: okAdapter("ctb"),
        nlb: okAdapter("nlb"),
        gmb: okAdapter("gmb"),
      },
    });

    expect(summary.outcomes).toEqual([
      expect.objectContaining({ operator: "gmb", ok: true }),
      expect.objectContaining({ operator: "ctb", ok: true }),
      expect.objectContaining({ operator: "nlb", ok: true }),
      { operator: "kmb", ok: false, error: "Stop count dropped from 12 to 1" },
    ]);
    expect(summary.manifest.kmb).toEqual(seed.kmb);
  });

  it("allows a stop count drop of 10 from the manifest", async () => {
    const outDir = await tempOutDir();
    const oldStops = Array.from({ length: 12 }, (_, i) => makeStop("kmb", `old-${i}`));
    await writeSnapshot(outDir, "kmb", buildStopFile("kmb", oldStops));
    const adapter: StopSourceAdapter = {
      operator: "kmb",
      async fetchStops() {
        return [rawStop("kmb", "new-1"), rawStop("kmb", "new-2")];
      },
    };
    const okAdapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops() {
        return [rawStop(operator, "1")];
      },
    });

    const summary = await crawlAndPublish({
      outDir,
      adapters: {
        kmb: adapter,
        ctb: okAdapter("ctb"),
        nlb: okAdapter("nlb"),
        gmb: okAdapter("gmb"),
      },
    });

    expect(summary.outcomes).toEqual([
      expect.objectContaining({ operator: "gmb", ok: true }),
      expect.objectContaining({ operator: "ctb", ok: true }),
      expect.objectContaining({ operator: "nlb", ok: true }),
      expect.objectContaining({ operator: "kmb", ok: true, count: 2 }),
    ]);
  });

  it("uses per-operator request concurrency defaults", async () => {
    const outDir = await tempOutDir();
    const seen: Partial<Record<Operator, number>> = {};
    const recordingAdapter = (operator: Operator): StopSourceAdapter => ({
      operator,
      async fetchStops(ctx) {
        seen[operator] = ctx.concurrency;
        return [rawStop(operator, "1")];
      },
    });
    const operators: Operator[] = ["kmb", "ctb", "nlb", "gmb"];
    const adapters = Object.fromEntries(
      operators.map((op) => [op, recordingAdapter(op)]),
    ) as Record<Operator, StopSourceAdapter>;

    await crawlAndPublish({ outDir, adapters });

    expect(seen).toEqual({ kmb: 1, ctb: 8, nlb: 4, gmb: 8 });
  });


});

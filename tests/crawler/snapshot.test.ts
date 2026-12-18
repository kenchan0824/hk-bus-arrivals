// Tests for snapshot publishing: latest-only per-operator files, manifest
// writes, unconditional rewriting, and preserving other operators' entries.

import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildStopFile, readManifest, writeSnapshot } from "../../src/crawler/snapshot";
import type { Stop } from "../../src/shared/types";

const kmbStops: Stop[] = [
  {
    operator: "kmb",
    stopId: "S1",
    nameEn: "Central",
    nameTc: "中環",
    lat: 22.2819,
    lng: 114.1582,
    geohash: "wecnwpe",
  },
];

const ctbStops: Stop[] = [
  {
    operator: "ctb",
    stopId: "002403",
    nameEn: "Happy Valley (Upper)",
    lat: 22.2644,
    lng: 114.1886,
    geohash: "wecnwpd",
  },
];

async function tempOutDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "stops-snapshot-"));
}

async function setOldMtime(path: string, date: Date): Promise<void> {
  await utimes(path, date, date);
}

describe("buildStopFile", () => {
  it("serializes a compact stop file with a sha256 hash", () => {
    const built = buildStopFile("kmb", kmbStops);
    const expectedBytes = JSON.stringify({ operator: "kmb", stops: kmbStops });
    const expectedSha = createHash("sha256").update(expectedBytes).digest("hex");

    expect(built.bytes).toBe(expectedBytes);
    expect(built.sha256).toBe(expectedSha);
    expect(built.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(built.file).toEqual({ operator: "kmb", stops: kmbStops });
  });

  it("is deterministic and changes the hash when stop content changes", () => {
    const first = buildStopFile("kmb", kmbStops);
    const second = buildStopFile("kmb", kmbStops);
    expect(second.sha256).toBe(first.sha256);
    expect(second.bytes).toBe(first.bytes);

    const changedStops = [{ ...kmbStops[0], nameEn: "Central Station" }];
    const changed = buildStopFile("kmb", changedStops);
    expect(changed.sha256).not.toBe(first.sha256);
  });
});

describe("readManifest", () => {
  it("returns null when the directory or manifest does not exist", async () => {
    const dir = await tempOutDir();
    expect(await readManifest(dir)).toBeNull();
    expect(await readManifest(join(dir, "missing"))).toBeNull();
  });

  it("throws on malformed JSON and returns parsed entries without validation", async () => {
    const dir = await tempOutDir();
    await writeFile(join(dir, "manifest.json"), "{not json", "utf8");
    await expect(readManifest(dir)).rejects.toThrow();

    const raw = { kmb: { count: "one", sha256: "abc", updatedAt: "yesterday" } };
    await writeFile(join(dir, "manifest.json"), JSON.stringify(raw), "utf8");
    expect(await readManifest(dir)).toEqual(raw);
  });
});

describe("writeSnapshot", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("writes one operator's stop file and manifest", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    const dir = await tempOutDir();
    const built = buildStopFile("kmb", kmbStops);
    const manifest = await writeSnapshot(dir, "kmb", built);
    expect(await readFile(join(dir, "kmb.json"), "utf8")).toBe(built.bytes);

    const expectedManifest = {
      kmb: {
        count: 1,
        sha256: built.sha256,
        updatedAt: "2026-12-17T00:00:00.000Z",
      },
    };
    const manifestOnDisk = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect(manifestOnDisk).toEqual(expectedManifest);
    expect(manifest).toEqual(expectedManifest);
    expect((await readdir(dir)).sort()).toEqual(["kmb.json", "manifest.json"]);
  });

  it("rewrites the operator file and manifest even when content is unchanged", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    const dir = await tempOutDir();
    const first = await writeSnapshot(dir, "kmb", buildStopFile("kmb", kmbStops));
    const old = new Date("2020-01-01T00:00:00Z");
    const manifestPath = join(dir, "manifest.json");
    const stopPath = join(dir, "kmb.json");
    await setOldMtime(manifestPath, old);
    await setOldMtime(stopPath, old);

    vi.setSystemTime(new Date("2026-12-18T00:00:00Z"));
    const second = await writeSnapshot(dir, "kmb", buildStopFile("kmb", kmbStops));

    expect(second).toEqual({
      kmb: {
        count: 1,
        sha256: first.kmb?.sha256,
        updatedAt: "2026-12-18T00:00:00.000Z",
      },
    });
    expect((await stat(manifestPath)).mtimeMs).toBeGreaterThan(old.getTime());
    expect((await stat(stopPath)).mtimeMs).toBeGreaterThan(old.getTime());
  });

  it("writes a missing operator file and updates the manifest", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    const dir = await tempOutDir();
    await writeSnapshot(dir, "kmb", buildStopFile("kmb", kmbStops));
    await rm(join(dir, "kmb.json"));

    vi.setSystemTime(new Date("2026-12-18T00:00:00Z"));
    const manifest = await writeSnapshot(dir, "kmb", buildStopFile("kmb", kmbStops));

    expect(await readFile(join(dir, "kmb.json"), "utf8")).toBe(buildStopFile("kmb", kmbStops).bytes);
    expect(manifest.kmb?.updatedAt).toBe("2026-12-18T00:00:00.000Z");
    expect(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"))).toEqual(manifest);
  });

  it("preserves other operators' entries when writing one operator", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    const dir = await tempOutDir();
    const first = await writeSnapshot(dir, "kmb", buildStopFile("kmb", kmbStops));

    vi.setSystemTime(new Date("2026-12-18T00:00:00Z"));
    const second = await writeSnapshot(dir, "ctb", buildStopFile("ctb", ctbStops));

    expect(second.kmb).toEqual(first.kmb);
    expect(second.ctb).toEqual({
      count: 1,
      sha256: buildStopFile("ctb", ctbStops).sha256,
      updatedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(await readFile(join(dir, "ctb.json"), "utf8")).toBe(buildStopFile("ctb", ctbStops).bytes);
  });

  it("updates updatedAt when an operator's content changes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    const dir = await tempOutDir();
    const first = await writeSnapshot(dir, "kmb", buildStopFile("kmb", kmbStops));
    const changedStops = [{ ...kmbStops[0], nameEn: "Central Station" }];

    vi.setSystemTime(new Date("2026-12-18T00:00:00Z"));
    const second = await writeSnapshot(dir, "kmb", buildStopFile("kmb", changedStops));

    expect(second.kmb?.sha256).not.toBe(first.kmb?.sha256);
    expect(second.kmb?.updatedAt).toBe("2026-12-18T00:00:00.000Z");
  });

  it("writes empty stops unconditionally", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    const dir = await tempOutDir();
    const built = buildStopFile("kmb", []);
    const manifest = await writeSnapshot(dir, "kmb", built);

    expect(manifest).toEqual({
      kmb: {
        count: 0,
        sha256: built.sha256,
        updatedAt: "2026-12-17T00:00:00.000Z",
      },
    });
    expect(await readFile(join(dir, "kmb.json"), "utf8")).toBe(built.bytes);
    expect(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"))).toEqual(manifest);
  });
});

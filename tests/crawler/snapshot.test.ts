// Tests for snapshot publishing: latest-only per-operator files, atomic
// manifest writes, hash-based change detection, unchanged operators left
// untouched, missing-file restore, and no leftover .tmp files.

import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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

async function findTempFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const found: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await findTempFiles(path)));
    } else if (entry.name.endsWith(".tmp")) {
      found.push(path);
    }
  }
  return found;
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

  it("throws on malformed JSON or invalid entries", async () => {
    const dir = await tempOutDir();
    await writeFile(join(dir, "manifest.json"), "{not json", "utf8");
    await expect(readManifest(dir)).rejects.toThrow();

    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({ kmb: { count: "one", sha256: "abc", updatedAt: "yesterday" } }),
      "utf8",
    );
    await expect(readManifest(dir)).rejects.toThrow();

    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify({ schemaVersion: 1, updatedAt: "2026-12-17T00:00:00Z", operators: {} }),
      "utf8",
    );
    await expect(readManifest(dir)).rejects.toThrow();
  });
});

describe("writeSnapshot", () => {
  it("writes latest-only stop files and a manifest, with no temp files left behind", async () => {
    const dir = await tempOutDir();
    const now = new Date("2026-12-17T00:00:00Z");
    const manifest = await writeSnapshot(dir, { kmb: kmbStops }, now);

    const built = buildStopFile("kmb", kmbStops);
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
    expect(await findTempFiles(dir)).toEqual([]);
  });

  it("rewrites the operator file and manifest even when content is unchanged", async () => {
    const dir = await tempOutDir();
    const first = await writeSnapshot(dir, { kmb: kmbStops }, new Date("2026-12-17T00:00:00Z"));
    const old = new Date("2020-01-01T00:00:00Z");
    const manifestPath = join(dir, "manifest.json");
    const stopPath = join(dir, "kmb.json");
    await setOldMtime(manifestPath, old);
    await setOldMtime(stopPath, old);

    const second = await writeSnapshot(dir, { kmb: kmbStops }, new Date("2026-12-18T00:00:00Z"));

    expect(second).toEqual({
      kmb: {
        count: 1,
        sha256: first.kmb?.sha256,
        updatedAt: "2026-12-18T00:00:00.000Z",
      },
    });
    expect((await stat(manifestPath)).mtimeMs).toBeGreaterThan(old.getTime());
    expect((await stat(stopPath)).mtimeMs).toBeGreaterThan(old.getTime());
    expect(await findTempFiles(dir)).toEqual([]);
  });

  it("writes a missing operator file and updates the manifest", async () => {
    const dir = await tempOutDir();
    await writeSnapshot(dir, { kmb: kmbStops }, new Date("2026-12-17T00:00:00Z"));
    await rm(join(dir, "kmb.json"));

    const manifest = await writeSnapshot(dir, { kmb: kmbStops }, new Date("2026-12-18T00:00:00Z"));

    expect(await readFile(join(dir, "kmb.json"), "utf8")).toBe(buildStopFile("kmb", kmbStops).bytes);
    expect(manifest.kmb?.updatedAt).toBe("2026-12-18T00:00:00.000Z");
    expect(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"))).toEqual(manifest);
  });

  it("updates only changed operators while keeping untouched entries", async () => {
    const dir = await tempOutDir();
    const first = await writeSnapshot(dir, { kmb: kmbStops }, new Date("2026-12-17T00:00:00Z"));
    const second = await writeSnapshot(
      dir,
      { ctb: ctbStops },
      new Date("2026-12-18T00:00:00Z"),
    );

    expect(second.kmb).toEqual(first.kmb);
    expect(second.ctb).toEqual({
      count: 1,
      sha256: buildStopFile("ctb", ctbStops).sha256,
      updatedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(await readFile(join(dir, "ctb.json"), "utf8")).toBe(buildStopFile("ctb", ctbStops).bytes);
    expect(await findTempFiles(dir)).toEqual([]);
  });

  it("updates updatedAt when an operator's content changes", async () => {
    const dir = await tempOutDir();
    const first = await writeSnapshot(dir, { kmb: kmbStops }, new Date("2026-12-17T00:00:00Z"));
    const changedStops = [{ ...kmbStops[0], nameEn: "Central Station" }];
    const second = await writeSnapshot(dir, { kmb: changedStops }, new Date("2026-12-18T00:00:00Z"));

    expect(second.kmb?.sha256).not.toBe(first.kmb?.sha256);
    expect(second.kmb?.updatedAt).toBe("2026-12-18T00:00:00.000Z");
  });

  it("writes empty updates unconditionally", async () => {
    const dir = await tempOutDir();
    const now = new Date("2026-12-17T00:00:00Z");
    const manifest = await writeSnapshot(dir, { kmb: [] }, now);
    const built = buildStopFile("kmb", []);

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

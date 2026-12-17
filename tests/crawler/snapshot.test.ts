// Tests for snapshot publishing: content-addressed versions, versioned
// file + atomic manifest writes, unchanged operators keeping entries and
// updatedAt, and no leftover .tmp files.

import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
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

describe("buildStopFile", () => {
  it("serializes a compact stop file with a content-addressed version", () => {
    const built = buildStopFile("kmb", kmbStops);
    const expectedBytes = JSON.stringify({ schemaVersion: 1, operator: "kmb", stops: kmbStops });
    const expectedSha = createHash("sha256").update(expectedBytes).digest("hex");

    expect(built.bytes).toBe(expectedBytes);
    expect(built.sha256).toBe(expectedSha);
    expect(built.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(built.version).toBe(expectedSha.slice(0, 16));
    expect(built.file).toEqual({ schemaVersion: 1, operator: "kmb", stops: kmbStops });
  });

  it("is deterministic and changes version when stop content changes", () => {
    const first = buildStopFile("kmb", kmbStops);
    const second = buildStopFile("kmb", kmbStops);
    expect(second.version).toBe(first.version);
    expect(second.bytes).toBe(first.bytes);

    const changedStops = [{ ...kmbStops[0], nameEn: "Central Station" }];
    const changed = buildStopFile("kmb", changedStops);
    expect(changed.version).not.toBe(first.version);
  });
});

describe("readManifest", () => {
  it("returns null when the directory or manifest does not exist", async () => {
    const dir = await tempOutDir();
    expect(await readManifest(dir)).toBeNull();
    expect(await readManifest(join(dir, "missing"))).toBeNull();
  });

  it("throws on malformed manifest JSON or invalid schema", async () => {
    const dir = await tempOutDir();
    await writeFile(join(dir, "manifest.json"), "{not json", "utf8");
    await expect(readManifest(dir)).rejects.toThrow();

    await writeFile(join(dir, "manifest.json"), JSON.stringify({ schemaVersion: 2, operators: {} }), "utf8");
    await expect(readManifest(dir)).rejects.toThrow();
  });
});

describe("writeSnapshot", () => {
  it("writes versioned stop files and a manifest, with no temp files left behind", async () => {
    const dir = await tempOutDir();
    const now = new Date("2026-12-17T00:00:00Z");
    const manifest = await writeSnapshot(dir, { kmb: kmbStops }, now);

    const built = buildStopFile("kmb", kmbStops);
    const snapshotPath = join(dir, "v", built.version, "kmb.json");
    expect(await readFile(snapshotPath, "utf8")).toBe(built.bytes);

    const manifestOnDisk = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect(manifestOnDisk).toEqual({
      schemaVersion: 1,
      updatedAt: "2026-12-17T00:00:00.000Z",
      operators: {
        kmb: {
          version: built.version,
          url: `v/${built.version}/kmb.json`,
          count: 1,
          sha256: built.sha256,
        },
      },
    });
    expect(manifest).toEqual(manifestOnDisk);
    expect(await findTempFiles(dir)).toEqual([]);
  });

  it("leaves updatedAt and entries unchanged when content is unchanged", async () => {
    const dir = await tempOutDir();
    const first = await writeSnapshot(dir, { kmb: kmbStops }, new Date("2026-12-17T00:00:00Z"));
    const second = await writeSnapshot(dir, { kmb: kmbStops }, new Date("2026-12-18T00:00:00Z"));

    expect(second.updatedAt).toBe(first.updatedAt);
    expect(second.operators.kmb).toEqual(first.operators.kmb);
    expect(await findTempFiles(dir)).toEqual([]);
  });

  it("updates only changed operators while keeping untouched entries", async () => {
    const dir = await tempOutDir();
    const first = await writeSnapshot(dir, { kmb: kmbStops }, new Date("2026-12-17T00:00:00Z"));
    const second = await writeSnapshot(
      dir,
      { ctb: ctbStops },
      new Date("2026-12-18T00:00:00Z"),
    );

    expect(second.updatedAt).toBe("2026-12-18T00:00:00.000Z");
    expect(second.operators.kmb).toEqual(first.operators.kmb);
    expect(second.operators.ctb?.count).toBe(1);
    expect(second.operators.ctb?.url).toBe(`v/${second.operators.ctb?.version}/ctb.json`);
    expect(await findTempFiles(dir)).toEqual([]);
  });

  it("ignores empty updates", async () => {
    const dir = await tempOutDir();
    const manifest = await writeSnapshot(dir, { kmb: [] }, new Date("2026-12-17T00:00:00Z"));
    expect(manifest.operators).toEqual({});
    expect(manifest.updatedAt).toBe("2026-12-17T00:00:00.000Z");
  });
});

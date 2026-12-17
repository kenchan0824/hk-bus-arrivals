// Tests for the file-backed stop-detail cache: missing/corrupt files load
// empty, entries persist round-trips, and keys are namespaced by operator.

import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StopDetailCache } from "../../src/crawler/cache";

async function tempCachePath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "stops-cache-"));
  return join(dir, "nested", "details.json");
}

describe("StopDetailCache", () => {
  it("loads as empty when the cache file is missing", async () => {
    const cache = new StopDetailCache(await tempCachePath());
    await cache.load();
    expect(cache.get("ctb", "002403")).toBeUndefined();
  });

  it("persists and reloads stop details", async () => {
    const file = await tempCachePath();
    const details = {
      nameEn: "Happy Valley (Upper)",
      nameTc: "跑馬地 (上)",
      lat: 22.264400182091,
      lng: 114.18864188053,
    };
    const cache = new StopDetailCache(file);
    await cache.load();
    cache.set("ctb", "002403", details);
    await cache.save();

    const reloaded = new StopDetailCache(file);
    await reloaded.load();
    expect(reloaded.get("ctb", "002403")).toEqual(details);
    const disk = JSON.parse(await readFile(file, "utf8"));
    expect(disk.schemaVersion).toBe(1);
    expect(disk.entries["ctb:002403"]).toEqual(details);
  });

  it("loads as empty when the cache file contains corrupt JSON", async () => {
    const file = await tempCachePath();
    const { mkdir } = await import("node:fs/promises");
    const { dirname } = await import("node:path");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "{not json", "utf8");

    const cache = new StopDetailCache(file);
    await cache.load();
    expect(cache.get("ctb", "1")).toBeUndefined();
  });

  it("keeps entries separate by operator", async () => {
    const cache = new StopDetailCache(await tempCachePath());
    await cache.load();
    const a = { nameEn: "Citybus stop", lat: 22.1, lng: 114.1 };
    const b = { nameEn: "Minibus stop", lat: 22.2, lng: 114.2 };
    cache.set("ctb", "1", a);
    cache.set("gmb", "1", b);
    expect(cache.get("ctb", "1")).toEqual(a);
    expect(cache.get("gmb", "1")).toEqual(b);
  });
});

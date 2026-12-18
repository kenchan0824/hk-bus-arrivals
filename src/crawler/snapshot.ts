// Writes one operator's stop file at `<operator>.json` plus manifest.json
// (written last) mapping each operator to its count, sha256, and updatedAt.
// Reads the previous manifest to preserve other operators' entries.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Operator, Stop, StopFile, StopsManifest } from "../shared/types";

export interface BuiltStopFile {
  file: StopFile;
  bytes: string;
  sha256: string;
}

export function buildStopFile(operator: Operator, stops: Stop[]): BuiltStopFile {
  const file: StopFile = { operator, stops };
  const bytes = JSON.stringify(file);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { file, bytes, sha256 };
}

export async function readManifest(outDir: string): Promise<StopsManifest | null> {
  try {
    const raw = await readFile(join(outDir, "manifest.json"), "utf8");
    return JSON.parse(raw) as StopsManifest;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function writeSnapshot(
  outDir: string,
  operator: Operator,
  built: BuiltStopFile,
): Promise<StopsManifest> {
  mkdirSync(outDir, { recursive: true });
  const manifestPath = join(outDir, "manifest.json");
  let manifest: StopsManifest = {};
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as StopsManifest;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }

  manifest[operator] = {
    count: built.file.stops.length,
    sha256: built.sha256,
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(join(outDir, `${operator}.json`), built.bytes, "utf8");
  writeFileSync(manifestPath, JSON.stringify(manifest), "utf8");
  return manifest;
}

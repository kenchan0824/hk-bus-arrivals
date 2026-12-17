// Writes crawler output as static files for hosting: content-addressed,
// immutable per-operator snapshot files under `v/<version>/<operator>.json`
// plus a manifest.json (temp file + rename, written last) that lists each
// operator's version/url/count/sha256. Operators not in a given update keep
// their previous manifest entry untouched.

import { createHash } from "node:crypto";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  Operator,
  OperatorManifestEntry,
  Stop,
  StopFile,
  StopsManifest,
} from "../shared/types";

export interface BuiltStopFile {
  file: StopFile;
  bytes: string;
  version: string;
  sha256: string;
}

export function buildStopFile(operator: Operator, stops: Stop[]): BuiltStopFile {
  const file: StopFile = { schemaVersion: 1, operator, stops };
  const bytes = JSON.stringify(file);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { file, bytes, version: sha256.slice(0, 16), sha256 };
}

function validateManifest(value: unknown): StopsManifest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid stops manifest: expected an object");
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.schemaVersion !== 1) {
    throw new Error(`Invalid stops manifest schemaVersion: ${String(candidate.schemaVersion)}`);
  }
  if (typeof candidate.updatedAt !== "string") {
    throw new Error("Invalid stops manifest updatedAt");
  }
  if (
    typeof candidate.operators !== "object" ||
    candidate.operators === null ||
    Array.isArray(candidate.operators)
  ) {
    throw new Error("Invalid stops manifest operators");
  }
  return value as StopsManifest;
}

export async function readManifest(outDir: string): Promise<StopsManifest | null> {
  const manifestPath = join(outDir, "manifest.json");
  let raw: string;
  try {
    raw = await readFile(manifestPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Invalid stops manifest JSON: ${(error as Error).message}`);
  }
  return validateManifest(parsed);
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function writeSnapshot(
  outDir: string,
  updates: Partial<Record<Operator, Stop[]>>,
  now: Date = new Date(),
): Promise<StopsManifest> {
  await mkdir(outDir, { recursive: true });
  const previous = await readManifest(outDir);
  const previousEntries: Partial<Record<Operator, OperatorManifestEntry>> =
    previous?.operators ?? {};
  const operators: Partial<Record<Operator, OperatorManifestEntry>> = { ...previousEntries };
  let changed = false;

  const updateOperators = Object.keys(updates) as Operator[];
  for (const operator of updateOperators) {
    const stops = updates[operator];
    if (!stops || stops.length === 0) {
      continue;
    }

    const built = buildStopFile(operator, stops);
    const versionDir = join(outDir, "v", built.version);
    await mkdir(versionDir, { recursive: true });

    const filePath = join(versionDir, `${operator}.json`);
    if (!(await fileExists(filePath))) {
      const tmpPath = `${filePath}.tmp`;
      await writeFile(tmpPath, built.bytes, "utf8");
      await rename(tmpPath, filePath);
    }

    const entry: OperatorManifestEntry = {
      version: built.version,
      url: `v/${built.version}/${operator}.json`,
      count: stops.length,
      sha256: built.sha256,
    };

    if (JSON.stringify(entry) !== JSON.stringify(previousEntries[operator])) {
      changed = true;
    }
    operators[operator] = entry;
  }

  const updatedAt =
    previous === null || previous.updatedAt === "" || changed
      ? now.toISOString()
      : previous.updatedAt;

  const manifest: StopsManifest = {
    schemaVersion: 1,
    updatedAt,
    operators,
  };

  const manifestPath = join(outDir, "manifest.json");
  const tmpManifestPath = `${outDir}/manifest.json.tmp`;
  await writeFile(tmpManifestPath, JSON.stringify(manifest), "utf8");
  await rename(tmpManifestPath, manifestPath);

  return manifest;
}

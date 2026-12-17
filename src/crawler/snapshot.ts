// Writes crawler output as static files for hosting: latest-only per-operator
// stop files at `<operator>.json` plus an atomically replaced manifest.json
// (temp file + rename, written last) mapping each operator to its count,
// sha256, and updatedAt. Unchanged operators are left untouched; a missing
// operator file with an unchanged hash is restored without touching the
// manifest. Failed/omitted operators keep their previous manifest entry.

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

const OPERATORS: Operator[] = ["kmb", "ctb", "nlb", "gmb"];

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

function validateEntry(operator: string, value: unknown): OperatorManifestEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Invalid stops manifest entry for ${operator}: expected an object`);
  }
  const entry = value as Record<string, unknown>;
  if (typeof entry.count !== "number" || !Number.isInteger(entry.count) || entry.count < 0) {
    throw new Error(`Invalid stops manifest count for ${operator}`);
  }
  if (typeof entry.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
    throw new Error(`Invalid stops manifest sha256 for ${operator}`);
  }
  if (
    typeof entry.updatedAt !== "string" ||
    entry.updatedAt.length === 0 ||
    Number.isNaN(Date.parse(entry.updatedAt))
  ) {
    throw new Error(`Invalid stops manifest updatedAt for ${operator}`);
  }
  return {
    count: entry.count,
    sha256: entry.sha256,
    updatedAt: entry.updatedAt,
  };
}

function validateManifest(value: unknown): StopsManifest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid stops manifest: expected an object");
  }
  const candidate = value as Record<string, unknown>;
  const manifest: StopsManifest = {};
  for (const operator of Object.keys(candidate)) {
    if (!OPERATORS.includes(operator as Operator)) {
      throw new Error(`Invalid stops manifest operator: ${operator}`);
    }
    manifest[operator as Operator] = validateEntry(operator, candidate[operator]);
  }
  return manifest;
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

async function atomicWrite(path: string, bytes: string): Promise<void> {
  const tmpPath = `${path}.tmp`;
  await writeFile(tmpPath, bytes, "utf8");
  await rename(tmpPath, path);
}

export async function writeSnapshot(
  outDir: string,
  updates: Partial<Record<Operator, Stop[]>>,
  now: Date = new Date(),
): Promise<StopsManifest> {
  await mkdir(outDir, { recursive: true });
  const previous = await readManifest(outDir);
  const manifest: StopsManifest = { ...(previous ?? {}) };
  let changed = false;

  const updateOperators = Object.keys(updates) as Operator[];
  for (const operator of updateOperators) {
    const stops = updates[operator];
    if (!stops || stops.length === 0) {
      continue;
    }

    const built = buildStopFile(operator, stops);
    const filePath = join(outDir, `${operator}.json`);
    const existing = previous?.[operator];

    if (existing && existing.sha256 === built.sha256) {
      if (!(await fileExists(filePath))) {
        await atomicWrite(filePath, built.bytes);
      }
      continue;
    }

    await atomicWrite(filePath, built.bytes);
    manifest[operator] = {
      count: stops.length,
      sha256: built.sha256,
      updatedAt: now.toISOString(),
    };
    changed = true;
  }

  if (previous === null || changed) {
    await atomicWrite(join(outDir, "manifest.json"), JSON.stringify(manifest));
  }

  return manifest;
}

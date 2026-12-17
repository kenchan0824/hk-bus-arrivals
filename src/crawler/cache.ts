// File-backed cache of per-stop details (names, coordinates, enabled flag)
// for operators whose APIs have no bulk stop list (Citybus, GMB). Persisted
// to a single JSON file keyed by `operator:stopId` so repeated crawls skip
// thousands of individual stop-detail requests. Shared safely across
// parallel operator workers (Node is single-threaded) and saved exactly
// once per crawl run by the orchestrator.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Operator } from "../shared/types";

export interface StopDetails {
  nameEn: string;
  nameTc?: string;
  nameSc?: string;
  lat: number;
  lng: number;
  enabled?: boolean;
}

interface CacheFile {
  schemaVersion: 1;
  entries: Record<string, StopDetails>;
}

function isValidDetails(value: unknown): value is StopDetails {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.nameEn === "string" &&
    (v.nameTc === undefined || typeof v.nameTc === "string") &&
    (v.nameSc === undefined || typeof v.nameSc === "string") &&
    (v.enabled === undefined || typeof v.enabled === "boolean") &&
    typeof v.lat === "number" &&
    Number.isFinite(v.lat) &&
    typeof v.lng === "number" &&
    Number.isFinite(v.lng)
  );
}

export class StopDetailCache {
  private entries: Record<string, StopDetails> = {};

  constructor(private readonly filePath: string) {}

  async load(): Promise<void> {
    this.entries = {};
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<CacheFile>;
      if (parsed.schemaVersion !== 1 || typeof parsed.entries !== "object" || parsed.entries === null) {
        return;
      }
      for (const [key, value] of Object.entries(parsed.entries)) {
        if (isValidDetails(value)) {
          this.entries[key] = value;
        }
      }
    } catch {
      this.entries = {};
    }
  }

  get(operator: Operator, stopId: string): StopDetails | undefined {
    return this.entries[`${operator}:${stopId}`];
  }

  set(operator: Operator, stopId: string, details: StopDetails): void {
    this.entries[`${operator}:${stopId}`] = details;
  }

  async save(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const payload: CacheFile = { schemaVersion: 1, entries: this.entries };
    const tmpPath = `${this.filePath}.tmp`;
    await writeFile(tmpPath, JSON.stringify(payload), "utf8");
    await rename(tmpPath, this.filePath);
  }
}

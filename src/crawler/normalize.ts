// Normalizes raw stops from any adapter into the common Stop schema:
// trims/re-falls-back names, validates and rounds coordinates to 6 decimal
// places, computes the fixed p7 geohash, dedupes by stopId (keeping the
// first occurrence), drops invalid rows (counted as `skipped`), and sorts
// by stopId.

import type { Operator, Stop } from "../shared/types";
import { encodeGeohash } from "../shared/geohash";
import type { RawStop } from "./adapters/types";

function clean(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function roundCoordinate(value: number): number {
  return Number(value.toFixed(6));
}

export function normalizeStops(
  operator: Operator,
  raw: RawStop[],
): { stops: Stop[]; skipped: number } {
  const seen = new Set<string>();
  const stops: Stop[] = [];
  let skipped = 0;

  for (const row of raw) {
    const stopId = clean(row.stopId);
    if (stopId === "") {
      skipped += 1;
      continue;
    }

    const nameTc = clean(row.nameTc);
    const nameSc = clean(row.nameSc);
    const nameEn = clean(row.nameEn) || nameTc || nameSc;
    if (nameEn === "") {
      skipped += 1;
      continue;
    }

    if (
      typeof row.lat !== "number" ||
      !Number.isFinite(row.lat) ||
      row.lat < -90 ||
      row.lat > 90 ||
      typeof row.lng !== "number" ||
      !Number.isFinite(row.lng) ||
      row.lng < -180 ||
      row.lng > 180
    ) {
      skipped += 1;
      continue;
    }

    if (seen.has(stopId)) {
      continue;
    }
    seen.add(stopId);

    const lat = roundCoordinate(row.lat);
    const lng = roundCoordinate(row.lng);
    const stop: Stop = {
      operator,
      stopId,
      nameEn,
      lat,
      lng,
      geohash: encodeGeohash(lat, lng, 7),
    };
    if (nameTc !== "") stop.nameTc = nameTc;
    if (nameSc !== "") stop.nameSc = nameSc;
    stops.push(stop);
  }

  stops.sort((a, b) => (a.stopId < b.stopId ? -1 : a.stopId > b.stopId ? 1 : 0));
  return { stops, skipped };
}

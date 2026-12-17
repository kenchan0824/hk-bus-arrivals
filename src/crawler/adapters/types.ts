// Adapter contract: each operator implements StopSourceAdapter to produce
// its raw stops. Adapters receive a CrawlContext (JSON fetcher and
// per-adapter request concurrency) and return RawStop rows, which the
// orchestrator normalizes.

import type { Operator } from "../../shared/types";

export interface RawStop {
  stopId: string;
  nameEn: string;
  nameTc?: string;
  nameSc?: string;
  lat: number;
  lng: number;
}

export interface CrawlContext {
  getJson<T>(url: string): Promise<T>;
  concurrency: number;
}

export interface StopSourceAdapter {
  operator: Operator;
  fetchStops(ctx: CrawlContext): Promise<RawStop[]>;
}

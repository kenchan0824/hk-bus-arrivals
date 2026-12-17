import type { Operator } from "../../shared/types";
import type { StopDetailCache } from "../cache";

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
  cache: StopDetailCache;
  concurrency: number;
}

export interface StopSourceAdapter {
  operator: Operator;
  fetchStops(ctx: CrawlContext): Promise<RawStop[]>;
}

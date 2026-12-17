// KMB (incl. LWB) adapter: the only operator with a bulk stop list — one
// request to data.etabus.gov.hk returns every stop with names and
// coordinates as strings.

import type { CrawlContext, RawStop, StopSourceAdapter } from "./types";

interface KmbStopRow {
  stop: string;
  name_en: string;
  name_tc?: string;
  name_sc?: string;
  lat: string;
  long: string;
}

interface KmbStopResponse {
  data: KmbStopRow[];
}

const KMB_STOPS_URL = "https://data.etabus.gov.hk/v1/transport/kmb/stop";

export const kmbAdapter: StopSourceAdapter = {
  operator: "kmb",
  async fetchStops(ctx: CrawlContext): Promise<RawStop[]> {
    const response = await ctx.getJson<KmbStopResponse>(KMB_STOPS_URL);
    return response.data.map((row) => ({
      stopId: row.stop,
      nameEn: row.name_en,
      nameTc: row.name_tc,
      nameSc: row.name_sc,
      lat: Number(row.lat),
      lng: Number(row.long),
    }));
  },
};

# 05: GMB Stop crawl

**What to build:** The independent GMB Operator crawl process. It obtains coordinates from the CSDI `STOP_GMB` GeoJSON and names from `/route-stop/{route_id}/{route_seq}` records, keyed by Stop ID, joining them into the unified Stop schema (`name_tc`, `name_sc`, `name_en`, `lat`, `lon`). Per-route/per-stop fetching uses the shared bounded worker pool with a configurable thread count; requirements include retries/backoff, timeouts, browser-like User-Agent, duplicate-ID merging, schema validation and deterministic output.

It emits the validated GMB Stop document that becomes `stops-GMB.json`. Route-stop records missing a CSDI coordinate and CSDI Stops missing route-stop names are skipped rather than failing the crawl, because CSDI snapshots can lag new route-stop entries. Recorded raw GMB/CSDI snapshots drive tests at the build-time crawler seam, including deterministic output under parallel workers. Meta handling and publication are owned by orchestration.

**Blocked by:** 01 Shared crawl modules

**Status:** done

- [x] Recorded GMB/CSDI fixtures yield the expected normalized Stops, each with a precision-7 `geohash` matching its coordinates.
- [x] CSDI `STOP_GMB` GeoJSON supplies coordinates and `/route-stop/{route_id}/{route_seq}` supplies names, joined keyed by Stop ID.
- [x] Unjoinable GMB records missing names or CSDI coordinates are skipped rather than failing the crawl.
- [x] Fetching uses the shared bounded worker pool with a configurable thread count and produces deterministic output under parallel workers.
- [x] Duplicate Stop IDs within GMB are merged.
- [x] Retries/backoff, timeouts and a browser-like User-Agent are exercised through the shared HTTP helper.
- [x] Output validates against the shared Stop schema and serializes deterministically as the `stops-GMB.json` document.
- [x] Tests run offline at the build-time crawler seam with no live API calls.
- [x] No meta handling or publication logic is included.

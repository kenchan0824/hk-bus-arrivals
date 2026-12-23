# 05: GMB Stop crawl

**What to build:** The independent GMB Operator crawl process. It obtains coordinates from the CSDI `STOP_GMB` GeoJSON and names from `/route-stop/{route_id}/{route_seq}` records, keyed by Stop ID, joining them into the unified Stop schema (`name_tc`, `name_sc`, `name_en`, `lat`, `lon`). Per-route/per-stop fetching uses the shared bounded worker pool with a configurable thread count; requirements include retries/backoff, timeouts, browser-like User-Agent, duplicate-ID merging, schema validation and deterministic output.

It emits the validated GMB Stop document that becomes `stops-GMB.json`. Recorded raw GMB/CSDI snapshots drive tests at the build-time crawler seam, including deterministic output under parallel workers. Meta handling and publication are owned by orchestration.

**Blocked by:** 01 Shared crawl modules

**Status:** ready-for-agent

- [ ] Recorded GMB/CSDI fixtures yield the expected normalized Stops, each with a precision-7 `geohash` matching its coordinates.
- [ ] CSDI `STOP_GMB` GeoJSON supplies coordinates and `/route-stop/{route_id}/{route_seq}` supplies names, joined keyed by Stop ID.
- [ ] Fetching uses the shared bounded worker pool with a configurable thread count and produces deterministic output under parallel workers.
- [ ] Duplicate Stop IDs within GMB are merged.
- [ ] Retries/backoff, timeouts and a browser-like User-Agent are exercised through the shared HTTP helper.
- [ ] Output validates against the shared Stop schema and serializes deterministically as the `stops-GMB.json` document.
- [ ] Tests run offline at the build-time crawler seam with no live API calls.
- [ ] No meta handling or publication logic is included.

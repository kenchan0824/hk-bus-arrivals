# 04: NLB Stop crawl

**What to build:** The independent NLB Operator crawl process. It uses the NLB route list plus per-route stop lists to collect unique Stops, mapping `stopName_c` → `name_tc`, `stopName_s` → `name_sc` and `stopName_e` → `name_en` alongside coordinates into the unified Stop schema. Per-route/per-stop fetching uses the shared bounded worker pool with a configurable thread count; requirements include retries/backoff, timeouts, browser-like User-Agent, duplicate-ID merging, schema validation and deterministic output.

It emits the validated NLB Stop document that becomes `stops-NLB.json`. Recorded raw NLB API snapshots drive tests at the build-time crawler seam, including deterministic output under parallel workers. Meta handling and publication are owned by orchestration.

**Blocked by:** 01 Shared crawl modules

**Status:** ready-for-agent

- [ ] Recorded NLB fixtures yield the expected normalized Stops, each with a precision-7 `geohash` matching its coordinates.
- [ ] Route list plus per-route stop lists collect unique Stops with `stopName_c`/`stopName_s`/`stopName_e` mapped to the unified name fields.
- [ ] Fetching uses the shared bounded worker pool with a configurable thread count and produces deterministic output under parallel workers.
- [ ] Duplicate Stop IDs within NLB are merged.
- [ ] Retries/backoff, timeouts and a browser-like User-Agent are exercised through the shared HTTP helper.
- [ ] Output validates against the shared Stop schema and serializes deterministically as the `stops-NLB.json` document.
- [ ] Tests run offline at the build-time crawler seam with no live API calls.
- [ ] No meta handling or publication logic is included.

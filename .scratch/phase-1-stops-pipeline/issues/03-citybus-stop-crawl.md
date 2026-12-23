# 03: Citybus Stop crawl

**What to build:** The independent Citybus Operator crawl process. It discovers unique Stop IDs from Citybus route and route-stop responses, fetches names and coordinates per Stop, and maps them directly to `name_tc`, `name_sc`, `name_en`, `lat` and `lon` in the unified Stop schema. Per-route/per-stop fetching uses the shared bounded worker pool with a configurable thread count; requirements include retries/backoff, timeouts, browser-like User-Agent, duplicate-ID merging, schema validation and deterministic output.

It emits the validated Citybus Stop document that becomes `stops-CTB.json`. Recorded raw Citybus API snapshots drive tests at the build-time crawler seam, including deterministic output under parallel workers. Meta handling and publication are owned by orchestration.

**Blocked by:** 01 Shared crawl modules

**Status:** ready-for-agent

- [ ] Recorded Citybus fixtures yield the expected normalized Stops, each with a precision-7 `geohash` matching its coordinates.
- [ ] Unique Stop IDs are discovered from route and route-stop responses, then names and coordinates come from the per-Stop endpoint.
- [ ] Fetching uses the shared bounded worker pool with a configurable thread count and produces deterministic output under parallel workers.
- [ ] Duplicate Stop IDs within Citybus are merged.
- [ ] Retries/backoff, timeouts and a browser-like User-Agent are exercised through the shared HTTP helper.
- [ ] Output validates against the shared Stop schema and serializes deterministically as the `stops-CTB.json` document.
- [ ] Tests run offline at the build-time crawler seam with no live API calls.
- [ ] No meta handling or publication logic is included.

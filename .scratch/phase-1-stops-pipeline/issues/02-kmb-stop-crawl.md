# 02: KMB Stop crawl

**What to build:** The independent KMB/LWB Operator crawl process. Using only KMB's bulk `/stop` data, it fetches, maps and validates KMB Stops into the unified Stop schema, deriving each Stop's `geohash`, merging duplicate Stop IDs within KMB, and emitting the validated, deterministically serialized KMB Stop document that becomes `stops-KMB.json`.

Recorded raw KMB/LWB API snapshots drive the tests at the build-time crawler seam; no live API calls. Meta handling and publication are owned by orchestration.

**Blocked by:** 01 Shared crawl modules

**Status:** ready-for-agent

- [ ] Recorded KMB/LWB fixture yields the expected normalized Stops, each with a precision-7 `geohash` matching its coordinates.
- [ ] Only the bulk `/stop` endpoint is used for KMB Stop data.
- [ ] Duplicate Stop IDs within KMB are merged.
- [ ] Missing language name fields fall back to an available language.
- [ ] Output validates against the shared Stop schema and serializes deterministically as the `stops-KMB.json` document.
- [ ] Tests run offline at the build-time crawler seam with no live API calls.
- [ ] No meta handling or publication logic is included.

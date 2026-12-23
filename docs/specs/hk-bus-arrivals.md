# HK Bus Arrivals — Product Spec

## Problem Statement

Hong Kong bus services are split across four operators (KMB, Citybus, NLB, GMB), each with its own apps and data APIs. A rider standing on a street often has several operator poles within a few tens of metres and just wants to know which buses are coming next. Existing options require knowing which operator's app to open or searching route by route; there is no small personal tool that listens to device location and merges estimated arrivals from nearby stops of all four operators.

## Solution

HK Bus Arrivals ("HKBA") is a personal, installable PWA hosted statically on Vercel with no accounts and no runtime backend.

- **Main screen:** header shows the nearest **Stop** (name + distance) within the **Search radius** and a settings button; body shows one merged arrival list (no per-stop cards); bottom bar has **Update location** and **Play/Pause**.
- **Arrival list:** merged across KMB, Citybus, NLB and GMB for all Stops within the **Search radius** (10–100m, default 25m), soonest first.
- **Rows:** operator badge, **Route code**, **Destination** and next ETA (`Due`, `3 min`); deduplicated by Route code + Destination; Routes with no ETA are hidden.
- **Settings:** Search radius, language (Traditional Chinese default, Simplified Chinese, English), **Update database**, and DATA.GOV.HK attribution.
- **Stop data:** one unified Stops schema; each operator is crawled by its own process and emits its own JSON file containing its Stops plus a derived geohash spatial index; a meta JSON records each operator's update time, stop count and SHA-1 hash.
- **Stored data:** Stops plus their derived geohash spatial index — no routes, route memberships, destinations or timetables. Route code, Destination and ETA come from the operators' all-routes-at-stop ETA responses at runtime via per-operator adapters.

## Phases

| Phase | Delivers | Demo |
|---|---|---|
| 1. Unified Stops schema & per-operator Stop files | One shared Stop schema; four independent operator crawl processes, each emitting its own stops JSON with a persisted geohash spatial index; one meta JSON with per-operator update time, stops count and SHA-1 hash; recorded-fixture tests | Running the Phase 1 pipeline updates each operator independently and writes `stops-{KMB,CTB,NLB,GMB}.json` plus `stops-meta.json` |
| 2. Core app loop (all operators) | Installable PWA shell, location tracking, geohash-indexed nearby lookup, radius, per-Stop IndexedDB cache driven by meta, runtime ETA adapters for all four operators, merged/deduped/sorted ETA list, 30s refresh + scroll pause + Play/Pause | Stand near stops anywhere in Hong Kong and see one merged arrival list across all four operators (zh-HK UI) |
| 3. Settings, languages & edge states | Full settings panel, zh-CN/English, attribution, permission-denied + Retry screen, loading/failure/empty states, PWA polish | Switch language, tune radius, recover from denied permission or failed data |
| 4. Daily automation & launch | Vercel + GitHub Actions daily rebuild, per-operator update handling, production verification | Daily crawl trigger; independent operator updates; failed crawl leaves previous data/deployment live |

### Phase 1 — Unified Stops schema & per-operator Stop files

**Goal:** one shared Stops schema, four independent operator processes, per-operator JSON files with a persisted geohash spatial index, and one meta JSON.

**Unified Stop schema** (shared TypeScript type + JSON schema, used by every operator file):

- `operator`: `KMB | CTB | NLB | GMB` (KMB covers LWB)
- `stop_id`: the operator's raw Stop ID
- `name_tc`, `name_sc`, `name_en`: flat name fields; fallback to an available language when one is missing
- `lat`, `lon`
- No `id` field: `(operator, stop_id)` identifies a Stop.
- That is the whole Stop record — no route code, route ID, direction, destination, membership or ETA is stored.

**Operator name mapping:**

- KMB / Citybus / GMB: `name_tc` / `name_sc` / `name_en` directly.
- GMB names come from `/route-stop/{route_id}/{route_seq}` records; `/stop/{stop_id}` has no name fields.
- NLB: `stopName_c` → `name_tc`, `stopName_s` → `name_sc`, `stopName_e` → `name_en`.

**Four separated crawl processes** (one per operator, total 4; each fetches, maps and validates only its own operator's data):

- `stops-KMB.json` — KMB/LWB: `/stop` only (bulk stops with coordinates and trilingual names); no `/route` or `/route-stop` crawl.
- `stops-CTB.json` — Citybus: route/route-stop calls only discover unique stop IDs; `/stop/{id}` supplies name and coordinates; route memberships are discarded.
- `stops-NLB.json` — NLB: route list + per-route stop list to collect unique Stops; `routeId`/direction are discarded.
- `stops-GMB.json` — GMB: CSDI `STOP_GMB` GeoJSON for coordinates plus `/route-stop/{route_id}/{route_seq}` for names, keyed by stop ID; region/route variants are discarded.
- **Multi-threading:** CTB, NLB and GMB use a bounded worker pool with configurable thread count for parallel per-route/per-stop fetching; KMB needs only one bulk request.
- **Reliability:** retries/backoff, timeouts, browser-like User-Agent; duplicate IDs within an operator are merged; output validates against the shared schema.
- **Sharing:** only schema, validation and HTTP helpers are shared between processes — operator source logic and outputs are separate.
- **Persisted geohash index:** after normalizing, deduping and sorting an operator's Stops, each crawl process encodes every Stop's `(lon, lat)` as a standard precision-7 geohash and groups raw `stop_id` values by cell. The index is embedded in the same operator JSON, so the file SHA-1 and update gating cover both Stops and index.
- **Determinism:** normalize and sort Stops by `operator`, `stop_id` with fixed key order/JSON formatting before writing; build the geohash index from those normalized Stops; sort cell keys and the `stop_id` arrays inside each cell; no timestamp inside the operator file, so identical Stops produce identical file bytes including the index.

Each per-operator JSON contains the Stops and their derived spatial index:

```json
{
  "schema_version": 1,
  "operator": "KMB",
  "stops": [ { "operator": "KMB", "stop_id": "stop-id-1", "name_tc": "...", "name_sc": "...", "name_en": "...", "lat": 22.3, "lon": 114.1 } ],
  "spatial_index": {
    "type": "geohash",
    "precision": 7,
    "cells": {
      "wec2n4k": ["stop-id-1"]
    }
  }
}
```

- `cells` maps each 7-character geohash cell to that operator's raw `stop_id`s in the cell; no Stop data is duplicated in the index.
- Empty cells are omitted; cell keys and `stop_id` arrays are sorted lexicographically.

**Meta JSON (`stops-meta.json`)** — keyed by operator:

- `updated_at`: ISO-8601 instant when that operator's stops file last changed.
- `stops_count`: length of that file's `stops` array.
- `sha1`: SHA-1 hex digest of the exact per-operator JSON file bytes (the file has no timestamp field, so this is stable when Stops are unchanged).

```json
{
  "schema_version": 1,
  "operators": {
    "KMB": { "updated_at": "2026-12-24T05:30:12+08:00", "stops_count": 6767, "sha1": "<40-char hex>" },
    "CTB": { "updated_at": "2026-12-23T05:30:09+08:00", "stops_count": 1187, "sha1": "<40-char hex>" },
    "NLB": { "updated_at": "2026-12-24T05:30:10+08:00", "stops_count": 332,  "sha1": "<40-char hex>" },
    "GMB": { "updated_at": "2026-12-24T05:30:14+08:00", "stops_count": 4777, "sha1": "<40-char hex>" }
  }
}
```

**Immediate, hash-gated meta update:**

- Each process updates its own meta entry immediately after writing its stops file; there is no end-of-run aggregation.
- Batch updates are gated by unmatched hashes: a matching file SHA-1 is a no-op; only a different hash replaces the file and updates `updated_at`.
- All four processes share one lock protecting the meta read-modify-write.

Per-process flow:

1. Write candidate operator JSON (Stops + geohash spatial index) to a temporary stops file; compute its `sha1` and `stops_count`.
2. Acquire the meta lock; read current meta (or initialise an empty meta if none exists).
3. Compare candidate `sha1` with this operator's existing `sha1`:
   - **Matched:** discard the temporary file, unlock meta and stop — no stops file or meta change; `updated_at` stays unchanged.
   - **Unmatched:** rename the temporary stops file into place (atomic replace of that operator's file).
4. For unmatched only: replace only this operator's meta entry (`updated_at` = now, `stops_count`, `sha1`) and atomically overwrite meta (write temp meta, then rename).
5. **Unlock meta** in every case — matched, unmatched, or failure.

Locking and failure semantics:

- The lock serialises concurrent operator updates; each process replaces only its own operator entry and preserves the other three.
- If a process fails before the rename: discard its temporary file; its previous stops file and meta entry (`updated_at`, `stops_count`, `sha1`) remain untouched while other operators refresh.
- Locks are always released, including on failure.

**Baseline and first run:**

- Generated Stop files and meta are never committed, so before the four processes start, the build seeds its working directory by fetching the current production deployment's published `stops-*.json` and `stops-meta.json` over HTTP (if a production deployment exists).
- An operator that fails or has a matching hash keeps that previous file and its old `updated_at`, `stops_count` and `sha1`.
- On the first-ever build (no previous files), any operator failure fails the build rather than publishing an incomplete index.

**Tests:**

- Each operator process independently with recorded raw snapshots: deterministic output under parallel workers, `operator` + raw `stop_id` uniqueness, no `id` field, name/coordinate normalization, dedupe, schema validation, deterministic precision-7 geohash cells (sorted cell keys and `stop_id` arrays, no empty cells).
- Meta flow: temp-write → locked read → hash compare; matched hash no-op (temp discarded, same `updated_at`, no meta write, meta unlocked); unmatched hash → atomic rename → meta overwrite → meta unlock.
- Concurrency and failure: parallel updates to different operator entries without lost updates; lock release on failure in both branches; leftover temp cleanup; old timestamps/counts/hashes preserved for failed operators.
- Integrity: SHA-1 matches exact file bytes (Stops + spatial index) and `stops_count` matches array length; `spatial_index` cells match the Stops' coordinates exactly; no route/route-membership data in any file.

### Phase 2 — Core app loop (all operators)

**Goal:** a usable end-to-end app on the unified Stop schema, merging arrivals from all operators.

**PWA shell and location:**

- Vite + React + TypeScript + `vite-plugin-pwa`, plain CSS; manifest name `HK Bus Arrivals`, short name `HKBA`; installable standalone on iPhone/Android.
- Request location permission on open; update every 30s while open and on foreground return.
- **Update location:** immediately fetches a fresh position, recomputes nearest/nearby Stops and triggers an ETA refresh.
- Location tracking is independent of Play/Pause.
- Great-circle ("straight-line") distance in metres; a Stop is a Nearby stop when `distance ≤ Search radius`. The header's Nearest stop is the closest of the Nearby stops; if there is no Nearby stop, no nearest Stop is shown.

**Client data storage & Stop-index cache:**

- **IndexedDB** (database `hkba`):
  - `stops` store: **one entry per Stop**, storing `{ operator, stop_id, name_tc, name_sc, name_en, lat, lon }` with compound primary key `[operator, stop_id]` (keyPath `["operator", "stop_id"]`); no `id` field, never per-operator blobs or raw JSON. Keys for one operator form a contiguous key range, so replacing one operator's Stops uses that range — no separate `operator` index.
  - `operator_meta` store: keyed by `operator`, storing `{ schema_version, updated_at, stops_count, sha1 }`; `updated_at` is that operator's cached last-update time. This is the only cached metadata — `stops-meta.json` is fetched fresh, not stored in IndexedDB.
  - `spatial_index` store: keyed by `operator`, storing that operator's published `{ type: "geohash", precision: 7, cells }`; each cell maps to raw `stop_id` values resolved against the `stops` store via `(operator, stop_id)`. The index is cached, not rebuilt in the browser.
- **localStorage:** only small preferences (Search radius, language).
- **Memory only:** current location, Nearby/Nearest Stops, ETA records, Play/Pause state. Location and ETAs are never persisted.

**Stop-index fetch and update flow:**

- **First run:** requires `stops-meta.json` and all four operator files (loading shown); fetch and schema-validate all four (Stops + spatial index), then write all Stop records, `operator_meta` entries and `spatial_index` entries in one all-or-nothing read-write transaction across the three stores.
- **Later runs:** fetch `stops-meta.json` with `cache: "no-store"`; compare meta `updated_at` with the cached `operator_meta.updated_at` as parsed instants (not raw strings).
- Download an operator's file only when meta `updated_at` is later than cached `updated_at`, or when that operator has no cached Stops or no cached `spatial_index`; client update gating uses time, not hash comparison.
- Fetch changed files with a cache-busted URL (`?v={updated_at}`) so HTTP/CDN caches cannot return a stale file; schema-validate parsed Stops and spatial index.
- In one read-write transaction across `stops` + `operator_meta` + `spatial_index`: delete all existing Stops for that operator via the `[operator, stop_id]` key range, `put` each new Stop as its own entry (keyed by its `operator` + `stop_id`), replace its `operator_meta` entry, and replace its `spatial_index` entry.
- If fetch or transaction fails/aborts: that operator's previous Stops, `operator_meta` and `spatial_index` remain intact while other operators continue; a failed `stops-meta.json` fetch leaves all three stores intact.
- **Update database** bypasses the time gate: fetch `stops-meta.json` fresh and re-download and replace all four operator files and their `spatial_index` entries regardless of cached `updated_at`.
- **Startup:** read all `stops` entries and each operator's `spatial_index` entry into memory; do not rebuild the index. A missing/invalid stored Stop or a missing/invalid stored `spatial_index` marks that operator's data stale and refetches it.

**Proximity lookup and radius:**

- Proximity lookup uses the persisted per-operator geohash index loaded from IndexedDB plus exact great-circle distance filtering — not a brute-force scan of every Stop and no runtime index rebuild.
- Query:
  1. Encode the current location as a precision-7 geohash cell.
  2. Look up that cell and its 8 neighboring cells (3×3 block) across the loaded operator indexes; each cell supplies candidate raw `stop_id`s, resolved to Stops in memory via `(operator, stop_id)`.
  3. Compute great-circle distance from the current location to every candidate; keep only those with `distance ≤ Search radius`.
  4. Sort kept Stops by distance ascending, tie-breaking by operator order `KMB → CTB → NLB → GMB` then `stop_id`; the first is the header's Nearest stop. If none are kept, there are no Nearby stops and no nearest Stop.
- **Coverage:** at Hong Kong's latitude a precision-7 geohash cell is about 141m (east-west) × 152m (north-south), both larger than the 100m maximum Search radius, so the 3×3 block always contains every Stop within radius, including at cell boundaries. Changing the maximum radius or covered region requires rechecking precision and neighborhood.
- The same great-circle distance function drives radius filtering, nearest selection and displayed distance; geohash is only a candidate prefilter, never the distance measure.
- Search radius: 10–100m control, default 25m, persisted in localStorage, applies immediately.

**Runtime ETA adapters (all operators):**

- Endpoints: KMB `/stop-eta/{stop_id}`; Citybus DPO batch `/v1/transport/batch/stop-eta/CTB/{stop_id}`; NLB DPO batch `/v1/transport/batch/stop-eta/NLB/{stop_id}`; GMB `/eta/stop/{stop_id}`.
- Normalize to one runtime record: `{ operator, stop_id, route_code, destination_tc, destination_sc, destination_en, eta_at }`.
- Route code and Destination come from the response, not the Stop files; `eta_at` is an absolute instant (ISO-8601 UTC).
- Failed requests leave the current list as-is and retry next tick.

**ETA filter (in adapters):**

- Keep every arrival record that has a non-empty valid ETA timestamp; drop only records with missing, empty or invalid ETA.
- Do not filter on remark, `noGPS`, `enabled` or scheduled/delayed labels — a bus with an ETA is shown either way.
- A Route whose records all lack an ETA is hidden (no arrivals).

**Arrival list:**

- Combine runtime records from all Nearby Stops; show only the next arrival per Route.
- Dedupe by (Route code + Destination) keeping the soonest; sort by ETA ascending, ties by Route code.
- Each row: operator badge, Route code, Destination, relative ETA (`Due` under 60s, else `N min`).

**Refresh state machine:**

- Poll ETAs every 30s when auto-refresh is playing, the page is at the top, and the document is visible.
- Scrolling down pauses polling; scrolling back to top resumes it unless manually paused.
- **Play/Pause** toggles manual pause/resume; pressing **Play** also scrolls the page to the top so polling resumes regardless of scroll position; icon/label reflects the effective updating state.
- Foreground return triggers an immediate ETA refresh.

**UI language:** Traditional Chinese only in this phase.

**Tests:**

- Playwright seam against the production build with stubbed geolocation, recorded raw operator responses for all four operators plus per-operator stop files/meta, fake clock, seeded IndexedDB/localStorage.
- Storage: only `stops`, `operator_meta` and `spatial_index` stores exist (no cached meta blob); one `stops` entry per Stop keyed by `[operator, stop_id]` with no `id` field; `spatial_index` keyed by `operator` mirrors the published index; update-time gating (later `updated_at` → download; equal/older → skip); first-run full fetch; atomic per-operator replacement across all three stores (old Stops deleted, new inserted individually, `operator_meta` and `spatial_index` replaced); rollback and partial failures; missing/invalid stored index triggers refetch.
- Unit seams: adapters mapping raw ETA payloads with ETA-presence filtering and timestamp normalization; geohash encoding, neighbor cells, 3×3 candidate completeness vs brute-force oracle, great-circle distance, deterministic distance filtering/nearest-within-radius; relative time, dedupe/sort.

### Phase 3 — Settings, languages & edge states

**Goal:** complete settings, trilingual UI and every edge state.

**Settings and localization:**

- **Settings panel** (from header): Search radius, language selector, **Update database**, and attribution `Data: DATA.GOV.HK — KMB/LWB, Citybus, NLB, Transport Department` (settings only, never main page).
- Languages: Traditional Chinese (default), Simplified Chinese, English; choice persisted in localStorage.
- All UI text, Stop names, Destinations and Route labels display in the chosen language; Stop names use `name_tc` / `name_sc` / `name_en`.

**Location permission denied:**

- Persistent `Location is required` screen with step-by-step instructions to enable location in browser/OS settings and a **Retry** button.
- Retry re-checks/re-requests permission and proceeds automatically once granted; no manual stop-search fallback.

**Stop-index edge states:**

- Show loading indicator on first run while fetching.
- First-run failure state points to **Update database** to retry; settings access stays reachable so it can be invoked.
- Failed later fetch leaves cached operator data and `operator_meta` untouched.

**Empty states:**

- No Stop within radius → `No stops within {radius}m` with radius control access; header shows no nearest Stop.
- Stops in range but no ETA → `No arrivals`; header still shows nearest Stop.
- No cached Stops at all (e.g. first-run failure) → header shows no nearest Stop; recovery is via **Update database**.

**PWA polish:** icons, theme colours, service-worker app-shell caching verified on iPhone/Android install.

**Tests:** Playwright stubs for permission denied/Retry, first-run failure, settings reachable from failure state, empty states, language switching/persistence, settings persistence, manifest/installability checks.

### Phase 4 — Daily automation & launch

**Goal:** keep the per-operator Stop files fresh automatically without a runtime backend.

**Build pipeline (ADR-0001):**

- Vercel Hobby project connected to private repo `kenchan0824/hk-bus-arrivals`.
- Production build seeds previous published stops files/meta, runs the four independent operator crawl processes (each updating its own file and meta entry via the locked flow), then builds the app.
- Generated Stop files and meta JSON are gitignored and never committed.

**Daily refresh:**

- GitHub Actions schedule at 05:30 HKT (21:30 UTC) POSTs to a Vercel Deploy Hook stored as the `VERCEL_DEPLOY_HOOK` repo secret.
- Each operator updates independently when its newly crawled stops hash differs from the existing `sha1` in meta.
- An operator with a matching hash or failed crawl keeps its previous published file and old `updated_at`, `stops_count`, `sha1`; other updated operators still deploy.
- If no complete usable set exists (or the overall build fails), the previous deployment stays live.

**Launch checks:** document ops setup, verify attribution/privacy (location never leaves device), run full Playwright suite against production build.

**Tests:** workflow/build configuration checks, per-operator partial-update/fallback checks, production smoke test.

## Testing Decisions

- Tests assert external behaviour at public seams, not implementation details; deterministic, no real operator API calls.
- **Seam 1 — built PWA in a real browser (Playwright, primary):** production build on `localhost`, stubbed geolocation, recorded raw operator API responses via network interception, fake clock, seeded IndexedDB/localStorage. Covers all operators end-to-end in Phase 2, then edge states in Phase 3.
- **Seam 2 — build-time crawler:** four per-operator crawl processes plus locked meta update flow, injected network, recorded raw API snapshots (KMB/LWB, Citybus, NLB, GMB). Asserts deterministic operator files (Stops + geohash spatial index), hash-gated updates, per-operator update times, stop counts, SHA-1 hashes and partial-update/partial-failure behaviour.
- **Unit seams (Vitest):** Stop and spatial-index schema validation; geohash encoding and neighbor-cell lookup; 3×3 candidate completeness against a brute-force oracle at precision 7 across Hong Kong coordinates, cell boundaries and max radius 100m; great-circle distance; distance filtering, deterministic sorting and nearest-within-radius selection (none when empty); runtime ETA adapters (ETA-presence filtering, timestamp normalization, route/destination mapping); relative time, dedupe/sort; meta/file hash verification.
- Seams remain open to amendment.

## Out of Scope

- Journey planning, routing, maps, manual stop/route search fallback, favourite stops.
- Accounts, login, sync, sharing, multi-user support.
- Timetable browsing; historical arrivals; fares; service alerts.
- Native iOS/Android apps or a CLI.
- Any runtime backend, database, or Vercel serverless/cron functions.
- Push notifications, background location tracking, offline ETA fetching.
- Ads or analytics.

## Further Notes

- **To confirm/amend later:** test-seam confirmation; icons/theme colours; any additional settings.
- **Build-time risk to verify:** the CTB/NLB/GMB crawls must finish (and fetch the previous published files) within Vercel Hobby's build time limit; tune worker concurrency if needed.
- **Ops setup:** GitHub Free private repos include 2,000 Actions minutes/month; Vercel Hobby works with personal private repos and Deploy Hooks (max 5 hooks, 60 triggers/hour).
- **Data facts:**
  - All four operator APIs are keyless and send `Access-Control-Allow-Origin: *`.
  - No "nearby stops" API exists, hence the prebuilt Stop files.
  - ETAs change roughly once a minute; some records are flagged as scheduled estimates (`Scheduled Bus`, `noGPS`, GMB `Scheduled`) but still carry ETA timestamps and are included; only records without a valid ETA are dropped.
  - DATA.GOV.HK terms require source attribution.
- **Vocabulary/decisions:** use terms defined in `GLOSSARY.md` (Operator, Stop, Route, Route code, Destination, ETA, Nearby stop, Nearest stop, Search radius, Stop index); architecture recorded in ADR-0001.

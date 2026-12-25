# HK Bus Arrivals — Product Spec

## Problem Statement

Hong Kong bus services are split across four operators (KMB, Citybus, NLB, GMB), each with its own apps and data APIs. A rider standing on a street often has several operator poles within a few tens of metres and just wants to know which buses are coming next. Existing options require knowing which operator's app to open or searching route by route; there is no small personal tool that listens to device location and merges estimated arrivals from nearby stops of all four operators.

## Solution

HK Bus Arrivals ("HKBA") is a personal, installable PWA hosted statically on Vercel.

- **Main screen:** header shows the nearest **Stop** (name + distance) within the **Search radius** and a settings button; body shows one merged arrival list; bottom bar has **Update location** and **Play/Pause**.
- **Arrival list:** merged across KMB, Citybus, NLB and GMB for all Stops within the **Search radius**, soonest first.
- **Rows:** operator badge, **Route code**, **Destination** and next ETA (`Due`, `3 min`).
- **Settings:** Search radius, language, **Update database**, and attribution.
- **Stop data:** unified Stops schema in per-operator JSON files, one `geohash` per Stop, and a meta JSON with each operator's update time, stop count and SHA-1 hash.
- **Runtime data:** Route code, Destination and ETA come from the operators' all-routes-at-stop ETA responses via per-operator adapters.

## Phases

| Phase | Delivers | Demo |
|---|---|---|
| 1. Unified Stops schema & per-operator Stop files | Shared Stop schema; four independent operator crawl processes; per-operator stops JSON + meta JSON; recorded-fixture tests | Running the Phase 1 pipeline updates each operator independently and writes `stops-{KMB,CTB,NLB,GMB}.json` plus `stops-meta.json` |
| 2. Core app loop (all operators) | Installable PWA shell, location tracking, geohash-indexed nearby lookup, radius, per-Stop IndexedDB cache driven by meta, runtime ETA adapters for all four operators, merged/deduped/sorted ETA list, 30s refresh + scroll pause + Play/Pause | Stand near stops anywhere in Hong Kong and see one merged arrival list across all four operators (zh-HK UI) |
| 3. Settings, languages & edge states | Full settings panel, zh-CN/English, attribution, permission-denied + Retry screen, loading/failure/empty states, PWA polish | Switch language, tune radius, recover from denied permission or failed data |
| 4. Daily automation & launch | Vercel + GitHub Actions daily rebuild, per-operator update handling, production verification | Daily crawl trigger; independent operator updates; failed crawl leaves previous data/deployment live |

### Phase 1 — Unified Stops schema & per-operator Stop files

**Goal:** one shared Stops schema, four independent operator processes, per-operator JSON files with a `geohash` field on each Stop, and one meta JSON.

**Unified Stop schema** (shared TypeScript type + JSON schema, used by every operator file):

- `operator`: `KMB | CTB | NLB | GMB` (KMB covers LWB)
- `stop_id`: the operator's raw Stop ID
- `name_tc`, `name_sc`, `name_en`: flat name fields; fallback to an available language when one is missing
- `lat`, `lon`
- `geohash`: standard precision-7 geohash derived from `(lon, lat)`
- `(operator, stop_id)` identifies a Stop.
- That is the whole Stop record.

**Operator name mapping:**

- KMB / Citybus: `name_tc` / `name_sc` / `name_en` directly.
- GMB: `name_tc` / `name_sc` / `name_en` from `/route-stop/{route_id}/{route_seq}` records.
- NLB: `stopName_c` → `name_tc`, `stopName_s` → `name_sc`, `stopName_e` → `name_en`.

**Four separated crawl processes** (one per operator, total 4; each fetches, maps and validates only its own operator's data):

- `stops-KMB.json` — KMB/LWB: `/stop` only (bulk stops with coordinates and trilingual names).
- `stops-CTB.json` — Citybus: route/route-stop calls discover unique stop IDs; `/stop/{id}` supplies names and coordinates.
- `stops-NLB.json` — NLB: route list + per-route stop list collect unique Stops.
- `stops-GMB.json` — GMB: CSDI `STOP_GMB` GeoJSON supplies coordinates; `/route-stop/{route_id}/{route_seq}` supplies names, keyed by stop ID. Records missing either joined side (a CSDI coordinate or route-stop names) are skipped rather than failing the crawl, because CSDI snapshots can lag new route-stop entries.
- **Multi-threading:** CTB, NLB and GMB use a bounded worker pool with configurable thread count for parallel per-route/per-stop fetching; KMB needs only one bulk request.
- **Reliability:** retries/backoff, timeouts, browser-like User-Agent; duplicate IDs within an operator are merged; output validates against the shared schema.
- **Sharing:** only schema, validation and HTTP helpers are shared between processes — operator source logic and outputs are separate.
- **Determinism:** after normalizing and sorting Stops by `operator`, `stop_id` with fixed key order/JSON formatting, each process writes each Stop's `geohash`; identical Stops produce identical file bytes.
- **Progress:** the build-time `npm run pipeline` command logs per-Operator start, Stop count, hash status and elapsed time, failure warnings, and a final batch summary; progress output is informational and does not affect the emitted files.

Each per-operator JSON contains only Stops:

```json
{
  "schema_version": 1,
  "operator": "KMB",
  "stops": [ { "operator": "KMB", "stop_id": "stop-id-1", "name_tc": "...", "name_sc": "...", "name_en": "...", "lat": 22.3, "lon": 114.1, "geohash": "wec2n4k" } ]
}
```

**Meta JSON (`stops-meta.json`)** — keyed by operator:

- `updated_at`: ISO-8601 instant when that operator's stops file last changed.
- `stops_count`: length of that file's `stops` array.
- `sha1`: SHA-1 hex digest of the exact per-operator JSON file bytes.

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

Per-process flow:

1. Write candidate stops JSON (each Stop including its `geohash`) to a temporary stops file; compute its `sha1` and `stops_count`.
2. Acquire the meta lock; read current meta (or initialise an empty meta if none exists).
3. Compare candidate `sha1` with this operator's existing `sha1`:
   - **Matched:** discard the temporary file and stop; `updated_at` stays unchanged.
   - **Unmatched:** rename the temporary stops file into place (atomic replace of that operator's file).
4. For unmatched only: replace only this operator's meta entry (`updated_at` = now, `stops_count`, `sha1`) and atomically overwrite meta (write temp meta, then rename).
5. **Unlock meta** in every case — matched, unmatched, or failure.

Locking and failure semantics:

- The lock serialises concurrent operator updates.
- If a process fails before the rename: discard its temporary file; its previous stops file and meta entry (`updated_at`, `stops_count`, `sha1`) remain untouched while other operators refresh.

**Baseline and first run:**

- Generated Stop files and meta are never committed, so before the four processes start, the build seeds its working directory by fetching the current production deployment's published `stops-*.json` and `stops-meta.json` over HTTP (if a production deployment exists).
- On the first-ever build (no previous files), any operator failure fails the build rather than publishing an incomplete set.

**Tests:**

- Operator crawl: deterministic output under parallel workers, `operator` + raw `stop_id` uniqueness, name/coordinate normalization, dedupe, schema validation, precision-7 `geohash` matching coordinates.
- Meta flow: temp-write → locked read → hash compare; matched hash no-op (temp discarded, same `updated_at`, no meta write, meta unlocked); unmatched hash → atomic rename → meta overwrite → meta unlock.
- Concurrency and failure: parallel updates to different operator entries without lost updates; lock release on failure in both branches; leftover temp cleanup; old timestamps/counts/hashes preserved for failed operators.
- Integrity: SHA-1 matches exact file bytes and `stops_count` matches array length.

### Phase 2 — Core app loop (all operators)

**Goal:** a usable end-to-end app on the unified Stop schema, merging arrivals from all operators.

**PWA shell and location:**

- Vite + React + TypeScript + `vite-plugin-pwa`, plain CSS; manifest name `HK Bus Arrivals`, short name `HKBA`; installable standalone on iPhone/Android.
- Request location permission on open; update every 30s while open and on foreground return.
- **Update location:** immediately fetches a fresh position, recomputes nearest/nearby Stops and triggers an ETA refresh.
- Location tracking is independent of Play/Pause.

**Client data storage & Stop cache:**

- **IndexedDB** (database `hkba`):
  - `stops` store: **one entry per Stop** (the unified Stop schema), compound primary key `[operator, stop_id]` (keyPath `["operator", "stop_id"]`); non-unique index `geohash` on the `geohash` field. Keys for one operator form a contiguous key range for replacing that operator's Stops.
  - `operator_meta` store: keyed by `operator`, storing `{ schema_version, updated_at, stops_count, sha1 }`; `updated_at` is that operator's cached last-update time.
- **localStorage:** Search radius and language preferences.
- **Memory only:** current location, Nearby/Nearest Stops, ETA records, Play/Pause state.

**Cached Stops fetch and update flow:**

- **First run:** requires `stops-meta.json` and all four operator files; fetch and schema-validate all four, then write all Stop records (including `geohash`) and `operator_meta` entries in one all-or-nothing read-write transaction.
- **Later runs:** fetch `stops-meta.json` with `cache: "no-store"`; compare meta `updated_at` with the cached `operator_meta.updated_at` as parsed instants.
- Client update gating is time-based: download an operator's file only when meta `updated_at` is later than cached `updated_at`, or when that operator has no cached Stops.
- Fetch changed files with a cache-busted URL (`?v={updated_at}`) to avoid stale HTTP/CDN responses; schema-validate parsed Stops including `geohash`.
- In one read-write transaction across `stops` + `operator_meta`: delete all existing Stops for that operator via the `[operator, stop_id]` key range, `put` each new Stop as its own entry (keyed by its `operator` + `stop_id`), and replace its `operator_meta` entry.
- If fetch or transaction fails/aborts: that operator's previous Stops and `operator_meta` remain intact while other operators continue; a failed `stops-meta.json` fetch leaves both stores intact.
- **Update database** bypasses the time gate: fetch `stops-meta.json` fresh and re-download and replace all four operator files regardless of cached `updated_at`.
- **Stale cache:** absent `operator_meta`, or a missing/invalid cached Stop or `geohash`, marks that operator stale and refetches it.

**Proximity lookup and radius:**

- Great-circle ("straight-line") distance in metres drives radius filtering, nearest selection and displayed distance.
- Query:
  1. Encode the current location as a precision-7 geohash cell; build its 3×3 neighborhood (the cell plus its 8 neighbors).
  2. In one `readonly` transaction on `stops`, call `getAll(cell)` through the `geohash` index for each of the 9 cells; the index spans all four operators, so one query covers every operator.
  3. Collect candidate Stops, compute great-circle distance from the current location, and keep those with `distance ≤ Search radius` (each kept Stop is a Nearby stop).
  4. Sort kept Stops by distance ascending, tie-breaking by operator order `KMB → CTB → NLB → GMB` then `stop_id`; the first is the header's Nearest stop. If none are kept, there are no Nearby stops and no nearest Stop.
- **Coverage:** at Hong Kong's latitude a precision-7 geohash cell is about 141m (east-west) × 152m (north-south), both larger than the 100m maximum Search radius, so the 3×3 block always contains every Stop within radius, including at cell boundaries. Changing the maximum radius or covered region requires rechecking precision and neighborhood.
- Search radius: 10–100m control, default 25m; applies immediately.

**Runtime ETA adapters (all operators):**

- Endpoints: KMB `/stop-eta/{stop_id}`; Citybus DPO batch `/v1/transport/batch/stop-eta/CTB/{stop_id}`; NLB DPO batch `/v1/transport/batch/stop-eta/NLB/{stop_id}`; GMB `/eta/stop/{stop_id}`.
- Normalize to one runtime record: `{ operator, stop_id, route_code, destination_tc, destination_sc, destination_en, eta_at }`.
- Route code and Destination come from the response; `eta_at` is an absolute instant (ISO-8601 UTC).
- Failed requests leave the current list as-is and retry next tick.

**ETA filter (in adapters):**

- Keep every arrival record with a non-empty valid ETA timestamp.
- A Route whose records all lack an ETA is hidden (no arrivals).

**Arrival list:**

- Combine runtime records from all Nearby Stops.
- Dedupe by (Route code + Destination) keeping the soonest; sort by ETA ascending, ties by Route code.
- Each row: operator badge, Route code, Destination, relative ETA (`Due` under 60s, else `N min`).

**Refresh state machine:**

- Poll ETAs every 30s when auto-refresh is playing, the page is at the top, and the document is visible.
- Scrolling down pauses polling; scrolling back to top resumes it unless manually paused.
- **Play/Pause** toggles manual pause/resume; pressing **Play** also scrolls the page to the top so polling resumes regardless of scroll position; icon/label reflects the effective updating state.
- Foreground return triggers an immediate ETA refresh.

**UI language:** Traditional Chinese only in this phase.

**Tests:**

- Playwright (Seam 1) storage and fetch: first-run transaction, time-gated updates, **Update database** bypass, atomic per-operator replacement, failure rollback and stale-cache refetch.
- Playwright (Seam 1) UI flow: proximity/radius/nearest, merged deduped sorted rows, ETA polling, scroll pause, Play/Pause and foreground refresh.
- Unit seams (Vitest) cover the geohash/geo and adapter/list units listed in Testing Decisions.

### Phase 3 — Settings, languages & edge states

**Goal:** complete settings, trilingual UI and every edge state.

**Settings and localization:**

- **Settings panel** (from header): Search radius control, language selector, **Update database**, and attribution `Data: DATA.GOV.HK — KMB/LWB, Citybus, NLB, Transport Department`.
- Languages: Traditional Chinese (default), Simplified Chinese, English.
- All UI text, Stop names, Destinations and Route labels display in the chosen language.

**Location permission denied:**

- Persistent `Location is required` screen with step-by-step instructions to enable location in browser/OS settings and a **Retry** button.
- Retry re-checks/re-requests permission and proceeds automatically once granted.

**Stop data edge states:**

- First run shows a loading indicator while fetching.
- First-run failure (no cached Stops) shows a recovery state pointing to **Update database**, with the settings panel reachable.

**Empty states:**

- No Stop within radius → `No stops within {radius}m` with radius control access.
- Stops in range but no ETA → `No arrivals`.

**PWA polish:** icons, theme colours, service-worker app-shell caching verified on iPhone/Android install.

**Tests:** Playwright coverage of permission denied/Retry, first-run loading/failure recovery, settings reachability, empty states, language switching/persistence, settings persistence, manifest/installability checks.

### Phase 4 — Daily automation & launch

**Goal:** keep the per-operator Stop files fresh automatically.

**Build pipeline (ADR-0001):**

- Vercel Hobby project connected to private repo `kenchan0824/hk-bus-arrivals`.
- Production build runs the Phase 1 crawl pipeline, then builds the app.

**Daily refresh:**

- GitHub Actions schedule at 05:30 HKT (21:30 UTC) POSTs to a Vercel Deploy Hook stored as the `VERCEL_DEPLOY_HOOK` repo secret.
- If no complete usable set exists or the build fails, the previous deployment stays live.

**Launch checks:** document ops setup, verify attribution/privacy (location never leaves device), run full Playwright suite against production build.

**Tests:** workflow/build configuration checks, per-operator partial-update/fallback checks, production smoke test.

## Testing Decisions

- Tests assert external behaviour at public seams, not implementation details; deterministic, no live operator API calls.
- **Seam 1 — built PWA in a real browser (Playwright, primary):** production build on `localhost`, stubbed geolocation, recorded raw operator API responses via network interception, fake clock, seeded IndexedDB/localStorage.
- **Seam 2 — build-time crawler:** four per-operator crawl processes plus locked meta update flow, injected network, recorded raw API snapshots (KMB/LWB, Citybus, NLB, GMB).
- **Unit seams (Vitest):** Stop schema validation including precision-7 `geohash`; geohash encoding and neighbor-cell lookup; 3×3 candidate completeness against an exhaustive distance oracle at precision 7 across Hong Kong coordinates, cell boundaries and max radius 100m; great-circle distance; deterministic distance filtering, sorting and nearest-within-radius selection (none when empty); IndexedDB `geohash` index queries across all operators; runtime ETA adapters (ETA-presence filtering, timestamp normalization, route/destination mapping); relative time, dedupe/sort; meta/file hash verification.
- Seams remain open to amendment.

## Out of Scope

- Journey planning, routing, maps, favourite stops.
- Accounts, login, sync, sharing, multi-user support.
- Timetable browsing; historical arrivals; fares; service alerts.
- Native iOS/Android apps or a user-facing CLI (the build-time `npm run pipeline` command is part of Phase 1, not a runtime CLI).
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
  - ETAs change roughly once a minute.
  - DATA.GOV.HK terms require source attribution.
- **Vocabulary/decisions:** use terms defined in `GLOSSARY.md` (Operator, Stop, Route, Route code, Destination, ETA, Nearby stop, Nearest stop, Search radius, Stop index); architecture recorded in ADR-0001.

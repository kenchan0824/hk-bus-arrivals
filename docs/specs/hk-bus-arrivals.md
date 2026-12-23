# HK Bus Arrivals — Product Spec

## Problem Statement

Hong Kong bus services are split across four operators (KMB, Citybus, NLB, GMB), each with its own apps and data APIs. A rider standing on a street often has several operator poles within a few tens of metres and just wants to know which buses are actually coming next, live. Existing options require knowing which operator's app to open or searching route by route; there is no small personal tool that simply listens to the device location and merges real-time arrivals from nearby stops of all four operators.

## Solution

HK Bus Arrivals ("HKBA") is a personal, installable PWA hosted statically on Vercel. On open it asks for and tracks device location, shows the nearest **Stop** (name + distance) in the header, and lists the next live **ETA** for every **Route** serving any **Stop** within the user's **Search radius** (10–100m, default 25m) across KMB, Citybus, NLB and GMB — merged into one list, soonest first. Each row shows the operator badge, **Route code**, **Destination** and next live ETA (`Due`, `3 min`), deduplicated by Route code + Destination. Routes with no live ETA (scheduled-only or absent) are hidden. Settings hold radius, language (Traditional Chinese default, Simplified Chinese, English), **Update database** and DATA.GOV.HK attribution. A bottom bar holds **Update location** and a **Play/Pause** button showing ETA auto-refresh state. No accounts and no runtime backend: the **Stop index** is built at build time and cached on device; the browser calls the operators' ETA APIs directly.

All four operators share **one unified Stops schema**, but each operator is crawled by its **own process** and emitted as its **own JSON file** with its own update time. Only the schema is shared. A **meta JSON** records each operator's update time, stop count and file hash (SHA-1). The stored files contain **Stops only** — no routes, route memberships, destinations or timetables. Route code, Destination, ETA and live status come from each operator's all-routes-at-stop ETA response at runtime, normalized by per-operator adapters into one runtime ETA shape.

## Phases

| Phase | Delivers | Demo |
|---|---|---|
| 1. Unified Stops schema & per-operator Stop files | One shared Stop schema; four independent operator crawl processes, each emitting its own stops JSON with its own update time; one meta JSON with update time, stops count and SHA-1 hash; recorded-fixture tests | Running the Phase 1 pipeline updates each operator independently and writes `stops-{KMB,CTB,NLB,GMB}.json` plus `stops-meta.json` |
| 2. Core app loop (all operators) | Installable PWA shell, location tracking, indexed nearby lookup, radius, per-Stop IndexedDB cache driven by meta, runtime ETA adapters for all four operators, merged/deduped/sorted live list, 30s refresh + scroll pause + Play/Pause | Stand near stops anywhere in Hong Kong and see one merged live arrival list across all four operators (zh-HK UI) |
| 3. Settings, languages & edge states | Full settings panel, zh-CN/English, attribution, permission-denied + Retry screen, loading/failure/empty states, PWA polish | Switch language, tune radius, recover from denied permission or failed data |
| 4. Daily automation & launch | Vercel + GitHub Actions daily rebuild, per-operator update handling, production verification | Daily crawl trigger; independent operator updates; failed crawl leaves previous data/deployment live |

### Phase 1 — Unified Stops schema & per-operator Stop files

**Goal:** one shared Stops schema, four independent operator processes, per-operator JSON files and one meta JSON.

- **Unified Stop schema** (shared TypeScript type + JSON schema, used by every operator file):
  - `id`: namespaced `{operator}:{source_stop_id}`; `operator`: `KMB | CTB | NLB | GMB` (KMB covers LWB); flat name fields `name_tc`, `name_sc`, `name_en` (fallback to an available language when one is missing); `lat`, `lon`.
  - Operator source mapping: KMB/CTB/GMB map `name_tc` / `name_sc` / `name_en` directly (GMB names come from `/route-stop/{route_id}/{route_seq}` records, since `/stop/{stop_id}` has no name fields); NLB maps `stopName_c` → `name_tc`, `stopName_s` → `name_sc`, `stopName_e` → `name_en`.
  - That is the whole Stop record. No route code, route ID, direction, destination, membership or ETA is persisted in any Stop file.
- **Four separated crawl processes** (one per operator, total 4). Each process fetches, maps and validates only its own operator's data, and writes its own JSON file:
  - `stops-KMB.json` — KMB/LWB: `/stop` only (bulk stops with coordinates and trilingual names); no `/route` or `/route-stop` crawl.
  - `stops-CTB.json` — Citybus: no bulk stop list, so route/route-stop calls are used **only to discover unique stop IDs**, then `/stop/{id}` supplies each Stop's name and coordinates; route memberships are discarded.
  - `stops-NLB.json` — NLB: route list + per-route stop list to collect unique Stops; routeId/direction are discarded.
  - `stops-GMB.json` — GMB: CSDI `STOP_GMB` GeoJSON for stop coordinates plus `/route-stop/{route_id}/{route_seq}` for stop names, keyed by stop ID; region/route variants are discarded.
  - **Multi-threading:** CTB, NLB and GMB processes support multi-threaded fetching through a bounded worker pool with configurable thread count, so their many per-route/per-stop requests run in parallel; KMB needs only one bulk request. Output is deterministic regardless of worker scheduling (sort/normalize before writing).
  - Each process uses retries/backoff, timeouts and a browser-like User-Agent; duplicate IDs within the operator are merged; output validates against the shared schema. Only schema/validation/HTTP helpers are shared between processes — operator source logic and outputs are separate.
  - Each per-operator JSON is self-describing with its own update time:

```json
{
  "schema_version": 1,
  "operator": "KMB",
  "updated_at": "2026-12-24T05:30:12+08:00",
  "stops": [ { "id": "KMB:...", "operator": "KMB", "name_tc": "...", "name_sc": "...", "name_en": "...", "lat": 22.3, "lon": 114.1 } ]
}
```

- **Meta JSON (`stops-meta.json`)** is keyed by operator and records each operator file's update time, stop count and SHA-1 hash:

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

  - **Immediate, hash-gated meta update:** each process updates meta as soon as its own stops file is written — there is no separate end-of-run aggregation. Server batch updates are driven by unmatched hashes: if the candidate file's SHA-1 matches the operator's existing `sha1` in meta, nothing is updated. All four processes share one lock protecting the meta read-modify-write. Each process follows this flow:
    1. Write the new stops JSON to a temporary stops file (same directory/filesystem) and compute its `sha1` and `stops_count`.
    2. Acquire the meta lock and read the current meta (or initialise an empty meta if none exists).
    3. Compare the candidate `sha1` with this operator's existing `sha1`. If matched, discard the temporary file, **unlock meta** and stop — no stops file or meta change and `updated_at` stays as it was.
    4. If unmatched, rename the temporary stops file into place (atomic replace of that operator's file).
    5. Replace only this operator's meta entry (`updated_at` = now, `stops_count`, `sha1` of the written file) and overwrite the meta file atomically (write temp meta, then rename).
    6. **Unlock meta** (the lock must be released in both the matched and unmatched cases, and on any failure).
  - The lock serialises meta updates from concurrent operator processes, so no process can lose another operator's entry. Each process only replaces its own operator entry and preserves the other three.
  - If a process fails before the rename, its temporary file is discarded and its previous stops file and meta entry (old `updated_at`, `stops_count`, `sha1`) remain untouched, while the other operators still refresh. Locks are always released (including on failure).
  - If an operator has no previous file at all (first run), the overall build fails rather than publishing an incomplete index.
  - `sha1` is the SHA-1 hex digest of the exact per-operator JSON file bytes; `stops_count` equals the length of its `stops` array.
- **Tests:** each operator process tested independently with recorded raw snapshots asserting deterministic per-operator output (including under parallel worker execution), namespaced IDs, coordinate/name normalization, dedupe and shared-schema validation; meta update flow tests covering temp-write → locked meta read → hash comparison, matched hash as a no-op (temp discarded, same `updated_at`, no meta write, meta unlocked), unmatched hash → atomic stops rename → meta overwrite → meta unlock, concurrent processes updating different operator entries without lost updates, lock release on failure in both branches, leftover temp cleanup, old timestamps/counts/hashes preserved for failed operators, and SHA-1 matching file bytes; one failing process leaving other outputs intact; no route/route-membership data present in any file.

### Phase 2 — Core app loop (all operators)

**Goal:** a usable end-to-end app on the unified Stop schema, merging live arrivals from all operators.

- **PWA shell:** Vite + React + TypeScript + `vite-plugin-pwa`, plain CSS. Manifest name `HK Bus Arrivals`, short name `HKBA`; installable standalone on iPhone/Android. Header shows nearest Stop name + distance and a settings button. Body shows one merged arrival list (no per-stop cards). Bottom bar has **Update location** and **Play/Pause**.
- **Location:** request permission on open; track every 30s while open, on foreground return, and immediately via **Update location**. Tracking is independent of Play/Pause. Straight-line distance; header shows the globally nearest Stop even if beyond the radius; body filters to `distance ≤ Search radius`.
- **Client data storage & Stop-index cache:**
  - **IndexedDB** (database `hkba`):
    - `stops` store: **one entry per Stop**, keyed by the namespaced Stop `id` (`{operator}:{source_stop_id}`), storing the unified Stop record exactly as defined in the schema (`id`, `operator`, `name_tc`, `name_sc`, `name_en`, `lat`, `lon`). No per-operator blob or raw JSON text is stored here. A non-unique index on `operator` lets the app fetch/replace all Stops for one operator.
    - `operator_meta` store: keyed by `operator`, holding `{ schema_version, updated_at, stops_count, sha1 }`; its `updated_at` is that operator's cached last-update time used for update gating. This is the only cached metadata — `stops-meta.json` itself is not cached in IndexedDB; it is fetched fresh when checking for updates.
  - **Stop data is never put in localStorage:** 13k Stops with trilingual names is multiple MB, beyond safe/quota-reliable localStorage, and localStorage is synchronous/blocking.
  - First run requires meta and all four operator files (loading shown); fetch and schema-validate all four, then write all Stop records and `operator_meta` entries in one all-or-nothing read-write transaction. Later runs fetch `stops-meta.json` fresh with `cache: "no-store"` and download an operator's file only when meta's `updated_at` is **later than that operator's cached `updated_at` in `operator_meta`** (or when that operator has no cached Stops) — client updates are driven by update time, not hash comparison. Fetch changed files with a cache-busted URL (`?v={updated_at}`) so HTTP/CDN caches cannot return a stale file; schema-validate the parsed Stops, then in a single read-write transaction across `stops` + `operator_meta`: delete all existing `stops` entries for that operator (via the `operator` index), `put` each new Stop as its own entry, and replace that operator's `operator_meta` entry. If the fetch or transaction fails/aborts, the previous Stops and `operator_meta` for that operator remain intact while other operators continue; a failed `stops-meta.json` fetch leaves the whole cache intact. **Update database** forces meta and file refresh. On startup read all entries from the `stops` store into memory and build the spatial index; a missing/invalid stored Stop causes its operator's data to be treated as stale and refetched.
  - **localStorage** holds only tiny preferences (Search radius, language). Current location, nearby Stops, ETA records, the spatial index and Play/Pause state are **memory-only** and never persisted; location and ETAs never leave the device.
- **Proximity lookup:** indexed spatial lookup over the Stops loaded from IndexedDB — not a brute-force scan of every Stop. Library choice is deferred to its own discussion (research pointer: `kdbush` + `geokdbush`); the spec only fixes the non-brute-force constraint.
- **Search radius:** 10–100m control, default 25m, persisted in localStorage, applies immediately.
- **Runtime ETA adapters (all operators):** call each Nearby Stop's all-routes-at-stop endpoint — KMB `/stop-eta/{stop_id}`, Citybus DPO batch `/v1/transport/batch/stop-eta/CTB/{stop_id}`, NLB DPO batch `/v1/transport/batch/stop-eta/NLB/{stop_id}`, GMB `/eta/stop/{stop_id}` — and normalize responses into one runtime record: `{ operator, stop_id, route_code, destination_tc, destination_sc, destination_en, eta_at, live }`. Route code and Destination come from the response, not the Stop files. `eta_at` is an absolute instant (ISO-8601 UTC). Failed requests leave the current list as-is and retry next tick.
- **Live-only filter (in adapters):** KMB drop missing/empty ETA and remark `Scheduled Bus`; Citybus drop empty ETA and remarks pointing at another operator (e.g. `KMB Cycle` — covered by the KMB request); NLB drop `noGPS: 1`, keep `noGPS: 0`; GMB drop `enabled:false` or remark `Scheduled`, keep `Delayed`.
- **Arrival list:** combine live runtime records from all Nearby Stops; show only the next arrival per Route; dedupe by (Route code + Destination) keeping the soonest; sort by ETA ascending, ties by Route code. Each row shows operator badge, Route code, Destination and relative ETA (`Due` under 60s, else `N min`).
- **Refresh state machine:** poll ETAs every 30s when auto-refresh is playing, the page is at the top, and the document is visible. Scrolling down pauses polling; scrolling back to top resumes it unless manually paused. **Play/Pause** toggles manual pause/resume and its icon/label reflects the effective updating state. Foreground return triggers an immediate ETA refresh.
- **UI language:** Traditional Chinese only in this phase.
- **Tests:** Playwright seam against the production build with stubbed geolocation, network interception (recorded raw operator responses for all four operators plus per-operator stop files/meta), fake clock and seeded IndexedDB/localStorage; storage tests for IndexedDB having only the `stops` (one entry per Stop, keyed by namespaced id) and `operator_meta` stores with no cached meta blob, per-operator update-time gating (meta `updated_at` later than cached → download; equal/older → skip), first-run full fetch, atomic per-operator replacement (old operator Stops deleted, new Stops inserted individually, `operator_meta` updated), rollback leaving previous Stops intact on transaction failure, partial failures; adapter unit tests mapping recorded raw ETA payloads into the runtime record with live-only filtering and timestamp normalization; unit seams for distance, relative time, dedupe/sort.

### Phase 3 — Settings, languages & edge states

**Goal:** complete settings, trilingual UI and every edge state.

- **Settings panel** (from header): Search radius, language selector (Traditional Chinese default, Simplified Chinese, English), **Update database**, and attribution `Data: DATA.GOV.HK — KMB/LWB, Citybus, NLB, Transport Department` (settings only, never on the main page). Radius and language persist in localStorage.
- **Localization:** all UI text, Stop names, Destinations and Route labels shown in the chosen language; default zh-HK; persisted choice.
- **Location permission denied:** persistent `Location is required` screen with step-by-step instructions to enable location in browser/OS settings and a **Retry** button; Retry re-checks/re-requests permission and proceeds automatically once granted. No manual stop-search fallback.
- **Stop index edge states:** loading indicator on first run while fetching; first-run failure state pointing to **Update database** to retry; failed later fetch leaves cached operator file(s) untouched.
- **Empty states:** no Stop within radius → `No stops within {radius}m` with access to radius controls while the header still shows nearest Stop; Stops in range but no live ETA → `No live arrivals`, nearest-Stop header stays visible.
- **PWA polish:** icons, theme colours, service-worker app-shell caching verified on iPhone/Android install.
- **Tests:** Playwright stubs for permission denied/Retry, first-run failure, empty states, language switching/persistence, settings persistence, manifest/installability checks.

### Phase 4 — Daily automation & launch

**Goal:** keep the per-operator Stop files fresh automatically without a runtime backend.

- **Build pipeline (ADR-0001):** Vercel Hobby project connected to the private repo `kenchan0824/hk-bus-arrivals`; the Vercel production build runs the four independent operator crawl processes (each updates its own stops file and meta entry immediately through the locked flow; no separate aggregation step), then builds the app. Generated Stop files and meta JSON are gitignored and never committed.
- **Daily refresh:** GitHub Actions schedule at 05:30 HKT (21:30 UTC) POSTs to a Vercel Deploy Hook stored as the `VERCEL_DEPLOY_HOOK` repo secret. Each operator updates independently when its newly crawled stops hash differs from the existing `sha1` in meta; an operator with a matching hash or a failed crawl keeps its previous published file, old timestamp, stop count and SHA-1, while other updated operators still deploy. If no complete usable set exists (or the overall build fails), the previous deployment stays live.
- **Launch checks:** document ops setup, verify attribution/privacy (location never leaves device), run the full Playwright suite against the production build.
- **Tests:** workflow/build configuration checks, per-operator partial-update/fallback checks and production smoke test.

## Testing Decisions

- Tests assert external behaviour at public seams, not implementation details; deterministic, no live operator APIs.
- **Seam 1 — built PWA in a real browser (Playwright, primary):** production build on `localhost`, stubbed geolocation, recorded raw operator API responses via network interception, fake clock, seeded IndexedDB/localStorage. Covers all four operators end-to-end in Phase 2, then edge states in Phase 3.
- **Seam 2 — build-time crawler:** four per-operator crawl processes plus the locked meta update flow, with injected network, fed recorded raw API snapshots (KMB/LWB, Citybus, NLB, GMB); asserts deterministic per-operator stops-only files (including parallel worker execution), hash-gated updates (matched hash → no-op; unmatched → file replaced and meta updated), per-operator update times, stop counts, SHA-1 file hashes and partial-update/partial-failure behaviour.
- **Unit seams (Vitest):** unified Stop schema validation; runtime ETA adapters against recorded raw payloads (live-only filtering, timestamp normalization, route/destination mapping); pure functions for distance, relative time formatting, dedupe/sort; meta/file hash verification. Spatial lookup unit seam is defined when the geo-index decision is made.
- Seams remain open to amendment.

## Out of Scope

- Journey planning, routing, maps, manual stop/route search fallback, favourite stops.
- Accounts, login, sync, sharing, multi-user support.
- Scheduled timetables or showing scheduled/non-live estimates; historical arrivals; fares; service alerts.
- Native iOS/Android apps or a CLI.
- Any runtime backend, database, or Vercel serverless/cron functions.
- Push notifications, background location tracking, offline ETA fetching.
- Ads or analytics.

## Further Notes

- **Deferred decision:** the spatial index for proximity/nearest lookup. Constraint: fast indexed lookup, not brute-force scan. Research pointer: `kdbush` + `geokdbush` (static k-d tree for geographic points with `around(index, lon, lat, maxResults, maxDistanceKm)`); decide before Phase 2 proximity work.
- **Update rules:** server batch update is gated by unmatched SHA-1 hashes (matching hash → no write; different hash → replace stops file, set new `updated_at` and update meta); client update is gated by meta `updated_at` being later than that operator's cached last-update time.
- **To confirm/amend later:** test-seam confirmation; icons/theme colours; any additional settings.
- **Ops setup:** GitHub Free private repos include 2,000 Actions minutes/month; Vercel Hobby works with personal private repos and Deploy Hooks (max 5 hooks, 60 triggers/hour).
- **Data facts:** all four operator APIs are keyless and send `Access-Control-Allow-Origin: *`; no "nearby stops" API exists, hence the prebuilt Stop files; ETAs change roughly once a minute; some estimates are scheduled-only (`Scheduled Bus`, `noGPS:1`, GMB `Scheduled`), so live-only filtering is required; DATA.GOV.HK terms require source attribution.
- **Vocabulary/decisions:** use terms defined in `GLOSSARY.md` (Operator, Stop, Route, Route code, Destination, ETA, Nearby stop, Nearest stop, Search radius, Stop index); architecture recorded in ADR-0001.

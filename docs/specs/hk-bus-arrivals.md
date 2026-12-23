# HK Bus Arrivals — Product Spec

## Problem Statement

Hong Kong bus services are split across four operators (KMB, Citybus, NLB, GMB), each with its own apps and data APIs. A rider standing on a street often has several operator poles within a few tens of metres and just wants to know which buses are actually coming next, live. Existing options require knowing which operator's app to open or searching route by route; there is no small personal tool that simply listens to the device location and merges real-time arrivals from nearby stops of all four operators.

## Solution

HK Bus Arrivals ("HKBA") is a personal, installable PWA hosted statically on Vercel. On open it asks for and tracks device location, shows the nearest **Stop** (name + distance) in the header, and lists the next live **ETA** for every **Route** serving any **Stop** within the user's **Search radius** (10–100m, default 25m) across KMB, Citybus, NLB and GMB — merged into one list, soonest first. Each row shows the operator badge, **Route code**, **Destination** and next live ETA (`Due`, `3 min`), deduplicated by Route code + Destination. Routes with no live ETA (scheduled-only or absent) are hidden. Settings hold radius, language (Traditional Chinese default, Simplified Chinese, English), **Update database** and DATA.GOV.HK attribution. A bottom bar holds **Update location** and a **Play/Pause** button showing ETA auto-refresh state. No accounts and no runtime backend: the **Stop index** is built daily at build time and cached on device; the browser calls the operators' ETA APIs directly.

## Phases

| Phase | Delivers | Demo |
|---|---|---|
| 1. Core loop (KMB/LWB) | Installable PWA, location tracking, Stop index, indexed nearby lookup, radius, live arrival list, 30s refresh + Play/Pause | Stand near a KMB/LWB stop and see live arrivals, Traditional Chinese UI |
| 2. All operators | Citybus, NLB and GMB in the Stop index and live arrival list, with per-operator live-only rules | Same, now merged across all four operators |
| 3. Settings, languages & edge states | Full settings panel, zh-CN/English, permission-denied screen, loading/failure/empty states, PWA polish | Switch language, tune radius, recover from denied permission or stale/failed data |
| 4. Daily automation & launch | Vercel + GitHub Actions daily rebuild, production verification | Daily crawl trigger; failed crawl leaves previous deployment live |

### Phase 1 — Core loop (KMB/LWB only)

**Goal:** a usable end-to-end app for KMB/LWB stops.

- **PWA shell:** Vite + React + TypeScript + `vite-plugin-pwa`, plain CSS. Manifest name `HK Bus Arrivals`, short name `HKBA`; installable standalone on iPhone/Android. Header shows nearest Stop name + distance and a settings button. Body shows one merged arrival list (no per-stop cards). Bottom bar has **Update location** and **Play/Pause**.
- **Location:** request permission on open; track every 30s while open, on foreground return, and immediately via **Update location**. Tracking is independent of Play/Pause. Straight-line distance; header shows the globally nearest Stop even if beyond the radius; body filters to `distance ≤ Search radius`.
- **Stop index (KMB/LWB):** build-time crawler (`crawl-index`) reads the keyless, CORS-open KMB API (`/stop`, `/route`, `/route-stop`; case-sensitive IDs, LWB included) and emits a compact deterministic normalized JSON index: per Stop — id, operator, names, latitude/longitude; per Stop — route memberships (Route code, direction/bound/service type where relevant, Destination). Client caches the JSON + last-updated marker in localStorage; first run requires a successful fetch (loading shown); later runs re-fetch if the last-update date is not today (HKT); **Update database** forces a fetch; a failed fetch never replaces the cached index.
- **Proximity lookup:** indexed spatial lookup over the Stop index — not a brute-force scan of every Stop. Library choice is deferred to its own discussion (research pointer: `kdbush` + `geokdbush`); the spec only fixes the non-brute-force constraint.
- **Search radius:** 10–100m control, default 25m, persisted in localStorage, applies immediately.
- **ETA list (KMB):** for each Nearby Stop call `/stop-eta/{stop_id}` (all routes at that stop), bypassing HTTP cache where needed; failed requests leave the current list as-is and retry next tick. Live only: drop missing/empty ETA and remark `Scheduled Bus`. Normalize operator timestamps to absolute instants. Show only the next arrival per Route; dedupe by (Route code + Destination) keeping the soonest; sort by ETA ascending, ties by Route code. Each row shows operator badge, Route code, Destination and relative ETA (`Due` under 60s, else `N min`).
- **Refresh state machine:** poll ETAs every 30s when auto-refresh is playing, the page is at the top, and the document is visible. Scrolling down pauses polling; scrolling back to top resumes it unless manually paused. **Play/Pause** toggles manual pause/resume and its icon/label reflects the effective updating state. Foreground return triggers an immediate ETA refresh.
- **UI language:** Traditional Chinese only in this phase.
- **Tests:** crawler seam with recorded KMB/LWB snapshots; unit seams for distance, live filter, relative time, dedupe/sort; Playwright seam against the production build with stubbed geolocation, network interception and fake clock.

### Phase 2 — All operators

**Goal:** merge live arrivals from KMB, Citybus, NLB and GMB.

- **Stop index:** extend the crawler to all operators — Citybus (`rt.data.gov.hk`: no bulk stop list, so `route-stop/CTB/{route}/{inbound|outbound}` for all 409 routes plus `/stop/{id}` for unique zero-padded 6-digit stop ids); NLB (`route.php?action=list`, per-route `stop.php?action=list`, 66 routes; `routeId` encodes direction); GMB (CSDI `STOP_GMB` GeoJSON for stop coordinates; `data.etagmb.gov.hk` routes/route-stops for names and memberships; route codes unique per region, `route_id` identifies a variant). Bounded concurrency, retries/backoff, timeouts, browser-like User-Agent, deterministic output. Store trilingual names/Destinations for Phase 3.
- **ETA fetching:** all-routes-at-stop endpoints where available — Citybus DPO batch `/v1/transport/batch/stop-eta/CTB/{stop_id}`, NLB DPO batch `/v1/transport/batch/stop-eta/NLB/{stop_id}`, GMB `/eta/stop/{stop_id}`; KMB unchanged. Normalize into one record: operator, stop, Route code, trilingual Destination, direction/bound, ETA timestamp, live flag.
- **Live-only filter per operator:** keep the Phase 1 rules; Citybus drop empty ETA and remarks pointing at another operator (e.g. `KMB Cycle` — that departure is covered by the KMB request); NLB drop `noGPS: 1`; GMB drop `enabled:false` or remark `Scheduled`; keep GMB `Delayed` and NLB `noGPS: 0`.
- **Merged list:** dedupe by (Route code + Destination) across all operators keeping soonest ETA; operator badge differentiates repeated Route codes; nearest Stop considers all operators.
- **Tests:** crawler seam with recorded snapshots for all four operators; Playwright fixtures per operator for live-only filtering, joint-route coverage and merged ordering/dedupe.

### Phase 3 — Settings, languages & edge states

**Goal:** complete settings, trilingual UI and every edge state.

- **Settings panel** (from header): Search radius, language selector (Traditional Chinese default, Simplified Chinese, English), **Update database**, and attribution `Data: DATA.GOV.HK — KMB/LWB, Citybus, NLB, Transport Department` (settings only, never on the main page). Radius and language persist in localStorage.
- **Localization:** all UI text, Stop names, Destinations and Route labels shown in the chosen language; default zh-HK; persisted choice.
- **Location permission denied:** persistent `Location is required` screen with step-by-step instructions to enable location in browser/OS settings and a **Retry** button; Retry re-checks/re-requests permission and proceeds automatically once granted. No manual stop-search fallback.
- **Stop index edge states:** loading indicator on first run while fetching; first-run failure state pointing to **Update database** to retry; failed later fetch leaves cached index untouched.
- **Empty states:** no Stop within radius → `No stops within {radius}m` with access to radius controls while the header still shows nearest Stop; Stops in range but no live ETA → `No live arrivals`, nearest-Stop header stays visible.
- **PWA polish:** icons, theme colours, service-worker app-shell caching verified on iPhone/Android install.
- **Tests:** Playwright stubs for permission denied/Retry, first-run failure, empty states, language switching/persistence, settings persistence, manifest/installability checks.

### Phase 4 — Daily automation & launch

**Goal:** keep the Stop index fresh automatically without a runtime backend.

- **Build pipeline (ADR-0001):** Vercel Hobby project connected to the private repo `kenchan0824/hk-bus-arrivals`; the Vercel production build runs `crawl-index` then the app build. Generated Stop index JSON is gitignored and never committed.
- **Daily refresh:** GitHub Actions schedule at 05:30 HKT (21:30 UTC) POSTs to a Vercel Deploy Hook stored as the `VERCEL_DEPLOY_HOOK` repo secret. A failed crawl or build leaves the previous deployment live.
- **Launch checks:** document ops setup, verify attribution/privacy (location never leaves device), run the full Playwright suite against the production build.
- **Tests:** workflow/build configuration checks and production smoke test.

## Testing Decisions

- Tests assert external behaviour at public seams, not implementation details; deterministic, no live operator APIs.
- **Seam 1 — built PWA in a real browser (Playwright, primary):** production build on `localhost`, stubbed geolocation, recorded raw operator API responses via network interception, fake clock, seeded localStorage. Grows with each phase.
- **Seam 2 — build-time crawler:** callable module with injected network, fed recorded raw API snapshots (KMB/LWB in Phase 1; all operators in Phase 2); asserts deterministic normalized Stop index and operator quirks.
- **Unit seams (Vitest):** pure functions with non-obvious logic — distance, ETA live filters, relative time formatting, dedupe/sort. Spatial lookup unit seam is defined when the geo-index decision is made.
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

- **Deferred decision:** the spatial index for proximity/nearest lookup. Constraint: fast indexed lookup, not brute-force scan. Research pointer: `kdbush` + `geokdbush` (static k-d tree for geographic points with `around(index, lon, lat, maxResults, maxDistanceKm)`); decide before Phase 1 proximity work.
- **To confirm/amend later:** Stop index staleness rule ("refresh when last-update date is not today, HKT"); test-seam confirmation; icons/theme colours; any additional settings.
- **Ops setup:** GitHub Free private repos include 2,000 Actions minutes/month; Vercel Hobby works with personal private repos and Deploy Hooks (max 5 hooks, 60 triggers/hour).
- **Data facts:** all four operator APIs are keyless and send `Access-Control-Allow-Origin: *`; no "nearby stops" API exists, hence the prebuilt Stop index; ETAs change roughly once a minute; some estimates are scheduled-only (`Scheduled Bus`, `noGPS:1`, GMB `Scheduled`), so live-only filtering is required; DATA.GOV.HK terms require source attribution.
- **Vocabulary/decisions:** use terms defined in `GLOSSARY.md` (Operator, Stop, Route, Route code, Destination, ETA, Nearby stop, Nearest stop, Search radius, Stop index); architecture recorded in ADR-0001.

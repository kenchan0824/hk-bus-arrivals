## Problem Statement

Hong Kong bus services are split across four operators (KMB, Citybus, NLB, GMB), each with its own apps and data APIs. A rider standing on a street often has several operator poles within a few tens of metres and just wants to know which buses are actually coming next, live. Existing options require knowing which operator's app to open or searching route by route; there is no small personal tool that simply listens to the device location and merges real-time arrivals from nearby stops of all four operators.

## Solution

HK Bus Arrivals ("HKBA") is a personal, installable PWA hosted statically on Vercel. On open it asks for and tracks device location, shows the nearest **Stop** (name + distance) in the header, and lists the next live **ETA** for every **Route** serving any **Stop** within the user's **Search radius** (10–100m, default 25m) across KMB, Citybus, NLB and GMB — merged into one list, soonest first. Each row shows the operator badge, **Route code**, **Destination** and next live ETA (`Due`, `3 min`), deduplicated by Route code + Destination. Routes with no live ETA (scheduled-only or absent) are hidden. Settings hold radius, language (Traditional Chinese default, Simplified Chinese, English), **Update database** and DATA.GOV.HK attribution. A bottom bar holds **Update location** and a **Play/Pause** button showing ETA auto-refresh state. No accounts and no runtime backend: the **Stop index** is built daily at build time and cached on device; the browser calls the operators' ETA APIs directly.

## User Stories

1. As a rider, I want the app to ask for and use my device location when I open it, so it can find stops near me without typing anything.
2. As a rider, I want my location tracked every 30 seconds while the app is open, so the nearest Stop and nearby Stops stay current as I move.
3. As a rider, I want location tracking to continue regardless of whether ETA auto-refresh is paused, so the nearest Stop stays accurate.
4. As a rider, I want a manual **Update location** button, so I can force an immediate location refresh and ETA refetch.
5. As a rider, I want the nearest **Stop**'s name and distance shown in the header, so I know which stop I am at.
6. As a rider, I want the header's nearest Stop refreshed with each 30s location update, so it reflects where I am now.
7. As a rider, I want every Stop within my Search radius from all four Operators merged together, so I do not miss a bus from another operator.
8. As a rider, I want Search radius measured as straight-line distance from my location to each Stop, so behaviour is consistent.
9. As a rider, I want a 10–100m Search radius control defaulting to 25m, so I can tune how many stops show given GPS drift and stop density.
10. As a rider, I want changing the radius to apply immediately, so I see its effect without reloading.
11. As a rider, I want my chosen radius remembered on later visits (default 25m), so I do not reset it every time.
12. As a rider, I want the merged list from all **Nearby stops**, not separate per-stop cards, so scanning is fast.
13. As a rider, I want each row to show operator badge, Route code, Destination and the next live ETA, so I know which bus, which operator and where it is heading.
14. As a rider, I want rows sorted by soonest live ETA first (ties by Route code), so the next bus is at the top.
15. As a rider, I want only one row per (Route code + Destination), keeping the soonest live ETA, so duplicate routes from multiple nearby Stops do not clutter the list.
16. As a rider, I want only the next arrival per Route, not the second or third.
17. As a rider, I want the ETA shown as relative time (`Due` under a minute, otherwise `N min`), so it is readable at a glance.
18. As a rider, I want only live ETAs displayed, hiding any Route whose estimate is scheduled-only, no-GPS or missing, so I am never misled by a timetable.
19. As a rider, I want ETAs auto-refreshed every 30 seconds, so arrival times stay fresh.
20. As a rider, I want a jointly operated route's live ETA fetched from the operator that actually publishes it, so the row is not missing.
21. As a rider, I want auto-refresh to pause when I scroll down, so rows do not jump while I read.
22. As a rider, I want auto-refresh to resume when I scroll back to the top, so the list refreshes naturally.
23. As a rider, I want a **Play/Pause** button at the bottom that shows whether ETA auto-refresh is currently running, so I always know if the data is updating.
24. As a rider, I want tapping Play/Pause to suspend or resume ETA auto-refresh manually, so I can freeze the list on demand.
25. As a rider, I want pausing to affect only ETA auto-refresh, not location tracking.
26. As a rider, I want ETA data to refresh promptly when the app returns to the foreground.
27. As a rider, I want the **Stop index** downloaded automatically on first run before any nearby lookup is possible, so the app can locate Stops.
28. As a rider, I want the app to check the Stop index's last-update date on later runs and re-download only when it is stale, so I am not waiting needlessly.
29. As a rider, I want a **Update database** action in settings, so I can force a fresh Stop index whenever I want.
30. As a rider, I want a failed Stop index download to leave the existing cached index untouched, so the app keeps working with what it has.
31. As a rider, I want a clear first-run failure state if the Stop index cannot be downloaded, pointing me to Update database to retry.
32. As a rider, I want that if location permission is denied, to see a persistent "Location is required" screen with step-by-step instructions to enable it in browser/OS settings and a **Retry** button, so I know exactly how to fix it.
33. As a rider, I want Retry to re-check/re-request permission and proceed automatically once granted, without restarting the app.
34. As a rider, I want a settings panel, reachable from the header, containing Search radius, language, Update database and attribution.
35. As a rider, I want to choose Traditional Chinese (default), Simplified Chinese or English in settings, with my choice remembered.
36. As a rider, I want all UI text, Stop names, Destinations and Route labels displayed in my chosen language.
37. As a rider, I want DATA.GOV.HK attribution ("Data: DATA.GOV.HK — KMB/LWB, Citybus, NLB, Transport Department") only in settings, not on the main page.
38. As a rider, I want to install the app from my iPhone or Android browser and open it standalone from the home screen as "HK Bus Arrivals" (short name "HKBA"), so it behaves like a native app.
39. As a rider, I want the app to work without an account and without sending my location to any server, so it stays personal and private.
40. As a rider, I want a clear "No stops within {radius}m" empty state with access to the radius control when no Stop is in range, while the header still shows the nearest Stop.
41. As a rider, I want a clear "No live arrivals" empty state when Stops exist in range but none has a live ETA, keeping the nearest-Stop header visible.
42. As a rider, I want failed ETA requests to leave the current list as-is and retry on the next tick, so transient errors do not blank the screen.
43. As a rider, I want a loading indicator on first run while the Stop index is being fetched.
44. As the maintainer, I want the Stop index crawled and rebuilt daily after the operators refresh their static data, so Stops and Route memberships stay current.
45. As the maintainer, I want a failed crawl or build to leave the previous deployment live, so the app never goes down because of a bad crawl.
46. As the maintainer, I want crawling to happen only during the build, with no runtime backend to operate.
47. As the maintainer, I want no generated Stop index committed to git, so history stays clean.

## Implementation Decisions

- **Architecture (ADR-0001):** static Vite + React + TypeScript PWA on Vercel (Hobby, personal private GitHub repo `kenchan0824/hk-bus-arrivals`), no runtime backend. A Vercel production build runs the stop-index crawler and then the app build. A daily GitHub Actions schedule (05:30 HKT = 21:30 UTC) POSTs to a Vercel Deploy Hook (stored as a repo secret). Generated Stop index JSON is never committed; if the crawl/build fails, the previous deployment stays live.
- **Stack:** Vite, React, TypeScript, `vite-plugin-pwa`, plain CSS (no UI framework), Vitest; Playwright for browser-level tests.
- **PWA shell:** manifest name `HK Bus Arrivals`, short name `HKBA`; installable standalone; service worker caches the app shell. Header shows nearest Stop name + distance and a settings button. Body shows the merged arrival list. Bottom bar has **Update location** and **Play/Pause** (whose icon/label reflects whether ETA auto-refresh is actually running). Settings panel holds the radius control, language select, **Update database**, and the attribution line.
- **Stop index:** a build-time crawler (`crawl-index`) fetches keyless, CORS-open operator data and emits a compact static normalized JSON index: per Stop — id, operator, trilingual names, latitude/longitude; per Stop — its Route memberships (Route code, direction/bound/service type where relevant, trilingual Destination). Source specifics: KMB `/stop`, `/route`, `/route-stop` (case-sensitive IDs; LWB included in KMB API); NLB `route.php?action=list` and per-route `stop.php?action=list` (66 routes; `routeId` encodes direction); GMB CSDI `STOP_GMB` GeoJSON for stop coordinates plus `data.etagmb.gov.hk` routes/route-stops for names and memberships (route codes unique per region, `route_id` identifies a variant); Citybus (`rt.data.gov.hk`) has no bulk stop list, so `route-stop/CTB/{route}/{inbound|outbound}` for all 409 routes plus `/stop/{id}` for each unique 6-digit zero-padded stop id. Crawler uses bounded concurrency, retries/backoff, timeouts and a browser-like User-Agent; output is deterministic. Total crawl is roughly 2–3k requests and runs within the Vercel build.
- **Stop index lifecycle (client):** cached locally (JSON + last-updated marker in localStorage; served from cache on subsequent loads). First run requires a successful fetch (loading indicator; failure state points to Update database). On later runs, re-fetch if the last-update date is not today (HKT — assumption to confirm). **Update database** forces a fetch; failures never replace the existing cached index.
- **Location:** use device geolocation on first open, on foreground return, every 30s while open, and immediately via **Update location**. Tracking is independent of Play/Pause. Distance is straight-line (haversine / equivalent spherical distance); the header shows the globally nearest Stop (even if beyond the radius), while the body filters Stops to `distance ≤ Search radius`.
- **Proximity lookup:** must use an indexed spatial lookup, not a brute-force scan of the whole Stop index. The specific spatial index/library is intentionally deferred to a follow-up discussion (research note in Further Notes).
- **ETA fetching:** for each Nearby Stop, call the operator's all-routes-at-that-stop endpoint once where available (KMB `/stop-eta/{stop_id}`; Citybus DPO batch `/v1/transport/batch/stop-eta/CTB/{stop_id}`; NLB DPO batch `/v1/transport/batch/stop-eta/NLB/{stop_id}`; GMB `/eta/stop/{stop_id}`). Requests bypass HTTP cache where needed (KMB's 300s cache header) and are bounded/failed silently. Normalize responses into a common record: operator, stop, Route code, trilingual Destination, direction/bound, ETA timestamp, live flag.
- **Live-only ETA filter:** exclude entries with missing/empty ETA; KMB remark "Scheduled Bus"; NLB `noGPS: 1`; GMB `enabled:false` or remark "Scheduled"; Citybus empty ETA / remarks pointing at another operator (e.g. "KMB Cycle" — that departure is covered by the KMB request). Live entries (including GMB "Delayed" remarks and NLB `noGPS: 0`) are kept. Operator timestamps are normalized to absolute instants (handle naive HKT strings and ISO `+08:00`).
- **Merged arrival list:** combine live entries from all Nearby Stops; dedupe by (Route code + Destination) keeping the soonest ETA; sort by ETA ascending, ties by Route code; render relative minutes computed from the ETA timestamp (`Due` if under 60s, otherwise `N min`); show the operator badge on each row because Route codes repeat across Operators.
- **Refresh state machine:** ETA polling runs every 30s when auto-refresh is manually playing, the page is at the top, and the document is visible. Scrolling down auto-pauses ETA polling; scrolling back to top auto-resumes it unless manually paused. Play/Pause toggles manual pause/resume and displays the effective state. Returning to the foreground triggers an immediate ETA refresh. Location tracking keeps its own 30s loop regardless.
- **Localization:** UI strings in zh-HK, zh-CN and en dictionaries; default zh-HK; persisted choice; names/descriptions pulled from the operator-provided fields for the selected language.
- **Persistence:** localStorage for Search radius (default 25m, range 10–100m), language (default zh-HK), and Stop index update timestamp; Stop index cached locally. No server-side storage.
- **Privacy/legal:** location never leaves the device; DATA.GOV.HK attribution lives only in settings.

## Testing Decisions

- Tests assert external behaviour at public seams, not implementation details; they are deterministic and never call live operator APIs.
- **Seam 1 — the built PWA in a real browser (Playwright, primary/highest seam):** runs the production build on `localhost` with stubbed device geolocation, recorded raw operator API responses served by network interception, a fake clock, and seeded localStorage. Covers: first-run fetch/loading, header nearest Stop, radius filtering/empty state, merged ordering/dedupe, live-only filtering across the four operators, relative ETA formatting, 30s refresh, scroll pause/resume, Play/Pause state, Update location, Update database, permission-denied instructions/Retry, language switching, persisted settings, and "No live arrivals".
- **Seam 2 — the build-time crawler:** a callable module with network injected, fed recorded raw API snapshots (KMB, Citybus, NLB, GMB); asserts the emitted normalized Stop index (all operators, coordinates, names, Route memberships) is deterministic and handles the known operator quirks. No live network.
- **Unit seams (Vitest):** pure functions with non-obvious logic — distance calculation, ETA live-filter rules, relative time formatting, dedupe/sort. Spatial lookup unit seam is defined when the geo-index decision is made; until then the browser seam exercises the lookup end-to-end.
- These seams are the proposed testing strategy and remain open to amendment.

## Out of Scope

- Journey planning, routing, maps, manual stop/route search fallback, or favourite stops.
- Accounts, login, sync, sharing, multi-user support.
- Scheduled timetables or showing scheduled/non-live estimates; historical arrivals; fares; service alerts.
- Native iOS/Android apps or a CLI.
- Any runtime backend, database, or Vercel serverless/cron functions.
- Push notifications, background location tracking, or offline ETA fetching.
- Ads or analytics.

## Further Notes

- **Deferred decision:** the spatial index for proximity/nearest lookup. Constraint: fast indexed lookup, not a brute-force scan. Research point: `kdbush` + `geokdbush` (static k-d tree for geographic points with ``around(index, lon, lat, maxResults, maxDistanceKm)``) is the standard JS fit; to be discussed and decided later.
- **To confirm/amend later:** Stop index staleness rule assumed as "refresh when last-update date is not today (HKT)"; test-seam confirmation; app icon/theme colours; any additional settings.
- **Ops setup still needed:** connect the GitHub repo to a Vercel project, create a Deploy Hook, add it as the `VERCEL_DEPLOY_HOOK` GitHub secret, and add the daily Actions schedule. GitHub Free private repos include 2,000 Actions minutes/month (far more than needed); Vercel Hobby works with personal private repos and Deploy Hooks (max 5 hooks, 60 triggers/hour).
- **Data facts from research:** all four operator APIs are keyless and send `Access-Control-Allow-Origin: *`; there is no "nearby stops" API, hence the prebuilt Stop index; ETAs change roughly once a minute; some estimates are scheduled-only (`Scheduled Bus`, `noGPS:1`, GMB "Scheduled"), so live-only filtering is required; DATA.GOV.HK terms require source attribution.
- **Vocabulary/decisions:** use terms defined in `GLOSSARY.md` (Operator, Stop, Route, Route code, Destination, ETA, Nearby stop, Nearest stop, Search radius, Stop index); architectural decision recorded in ADR-0001.

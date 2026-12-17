# HK Bus Arrivals PWA — Design

Date: 2026-12-17
Status: Design agreed in conversation; implementation plan for the crawler is separate.

## Intent

A PWA that uses the device's current location to show nearby Hong Kong bus stops
and their live ETAs. The user picks a search radius from 25 m to 100 m (default
50 m). Stops from all four operators (KMB/LWB, Citybus, NLB, GMB) share one
schema and one client-side index.

## Goals

- Get device location with the browser Geolocation API.
- Find stops within a user-selected radius (25–100 m) quickly.
- Query live ETAs from operator APIs directly from the browser and show route,
  destination, and next arrival times per nearby stop.
- Support stops from KMB/LWB, Citybus, NLB, and GMB in a common stop schema.
- Work as an installable PWA; stop data available offline after first download.
- No runtime backend API server. A scheduled backend job builds static stop
  snapshot files and publishes them to static hosting.

## Non-goals (for now)

- Accounts, favourites, route planning, push notifications, live vehicle maps.
- Historical data or archival storage.
- Supporting operators outside Hong Kong.
- Client-side crawling of operator stop lists.

## Constraints and fixed decisions

- **Four operators:** `kmb` (KMB/LWB), `ctb` (Citybus), `nlb`, `gmb`.
- **Search radius:** user-adjustable 25–100 m, default 50 m.
- **Geohash precision:** fixed at **p7** for every stop. At Hong Kong latitude a
  p7 cell is about 152.9 m (lat) × 141.5 m (lng). Radius changes never re-index.
- **Client storage:** IndexedDB, ~15k stop records (~3–5 MB), safe for iOS Safari.
  Index on `[datasetId, geohash]` (or equivalent); query 1–9 covering cells for
  25–100 m, then haversine-filter and sort by distance.
- **Stop data flow:** scheduled backend crawler → static versioned snapshot files
  → app checks manifest/update time → downloads changed files → rebuilds and
  swaps local IndexedDB dataset atomically.
- **ETAs:** fetched live by the app directly from operator APIs; all four APIs
  send `access-control-allow-origin: *`.
- **Crawler concurrency:** operator adapters run in parallel (bounded by
  `operatorConcurrency`, default 4), each with bounded request concurrency
  (default 4). The shared stop-detail cache is saved once after all operator
  workers settle to avoid concurrent temp-file writes. Set
  `--operator-concurrency 1` to serialize operators if rate-limited.

## Approaches considered

1. **Runtime backend API** — server queries operators and serves the app.
   Rejected: user does not want to run a server.
2. **Client-side crawl + IndexedDB index** — every device crawls operator APIs.
   Rejected after estimating cold rebuild ~8,500 requests / ~10–16 min on
   Wi-Fi (20–35 min on mobile), especially Citybus/GMB stop-detail calls.
3. **Scheduled backend crawler + static snapshots (chosen)** — crawler runs
   periodically (e.g. daily CI/cron), publishes versioned JSON + manifest to
   static hosting; client downloads and indexes locally. Best balance of
   freshness, cost, and zero runtime server.

## API knowledge

Detailed verified endpoints, response shapes, quirks, and crawl counts live in
`docs/hk-bus-eta-apis.md`.

Summary:

| Operator | Stop data | Requests for full crawl |
|---|---|---|
| KMB/LWB | Bulk stop list with coordinates; needs browser-like `User-Agent` | 1 |
| NLB | Route list + per-route stop list with coordinates | ~67 |
| Citybus | Route list → route-stops → `stop/{id}` per unique stop | ~2–4k |
| GMB | Region route list → route details → route-stops → `stop/{id}` per unique stop | several thousand |

- Citybus and GMB have no bulk stop-coordinate endpoint; route-stop responses
  lack coordinates.
- Backend crawler keeps a persistent stop-detail cache so only new stop IDs
  fetch details on later runs (cache is on the crawler side, not device side).
- ETA endpoints:

| Operator | Stop ETA |
|---|---|
| KMB | `GET https://data.etabus.gov.hk/v1/transport/kmb/stop-eta/{stop}` |
| Citybus | `GET https://rt.data.gov.hk/v1/transport/batch/stop-eta/CTB/{stop}` |
| NLB | `GET https://rt.data.gov.hk/v1/transport/batch/stop-eta/NLB/{stop}` |
| GMB | `GET https://data.etagmb.gov.hk/eta/stop/{stop_id}` |

## Common stop schema

```ts
type Operator = "kmb" | "ctb" | "nlb" | "gmb";

interface Stop {
  id: string;        // `${operator}:${stopId}` — globally unique
  operator: Operator;
  stopId: string;    // operator-native ID (string)
  nameEn: string;
  nameTc?: string;
  nameSc?: string;
  lat: number;       // WGS84
  lng: number;
  geohash: string;   // fixed p7
}
```

IDs collide across operators, so always composite `operator + stopId`.

## Static snapshot layout

```text
/stops/manifest.json
/stops/v/<version>/kmb.json
/stops/v/<version>/ctb.json
/stops/v/<version>/nlb.json
/stops/v/<version>/gmb.json
```

- Each operator file is immutable and content-addressed (`version` = hash of
  file content). Manifest lists per-operator `version`, `url`, `count`,
  `sha256`, and source timestamp; manifest URL uses short/no-cache.
- Publish order: versioned files first, manifest last (atomic publish). Keep
  old versions for rollback and for clients mid-download.
- Backend crawl runs periodically (default daily) and publishes only changed
  operator files; unchanged operators keep their existing manifest entry.

## Client storage and query

IndexedDB stores:

- `stops`: records keyed by composite dataset+stop ID, indexed by
  `[datasetId, geohash]` (or per-operator dataset ID + geohash).
- `meta`: `schemaVersion`, per-operator active `datasetId`/version, hashes,
  last successful check.

Update flow:

1. On app open (at most once per day) and on manual refresh, fetch manifest.
2. Compare versions/hashes with stored state; download changed operator files.
3. Parse/validate and write into a staging dataset in chunks (e.g. 500–1,000
   records per transaction).
4. Atomically flip active dataset pointer, then delete old dataset records.
5. On any failure, keep the previous dataset active.

Query:

1. Compute bounding box for selected radius `r` (25–100 m).
2. Enumerate p7 geohash cells overlapping the bbox (1–9 cells for 25–100 m,
   up to 16 at 200 m).
3. Index range query per cell; collect candidates.
4. Haversine filter `distance <= r`, sort ascending.

Storage safety: call `navigator.storage.persist()` after install; handle
`QuotaExceededError` and eviction by re-downloading snapshot. 3–5 MB is far
below iOS Safari limits (iOS 17+ allows a large fraction of free disk; old
iOS had ~1 GB per-origin baseline).

## Tech stack

- TypeScript + Vite, PWA via `vite-plugin-pwa`.
- IndexedDB via `idb`.
- Tests: Vitest + `fake-indexeddb` for client; Vitest with fake fetch/cache
  for crawler.
- Crawler: Node 20+ CLI script, no runtime server; scheduled via CI/cron.
- Suggested layout:

```text
src/shared/          # types, geohash encode/cover helpers
src/crawler/         # HTTP, cache, operator adapters, normalize, snapshot, CLI
src/app/             # PWA UI, IndexedDB, ETA adapters, nearby query
public/stops/        # generated manifest + versioned snapshots (or deploy dir)
```

## Delivery order

1. Core functions first: shared schema/geohash, crawler + snapshot, then
   client IndexedDB + nearby query + KMB end-to-end.
2. Add NLB, Citybus, GMB adapters/ETA adapters on same schema.
3. PWA shell polish, service worker, refresh UX.

## Open items

- Static hosting provider and scheduler target (plan assumes snapshot output
  directory; GitHub Actions cron committing to the repo is a default wiring).
- UI look and feel.
- Exact refresh cadence defaults (suggested: backend daily; client checks once
  per day on open + manual refresh).

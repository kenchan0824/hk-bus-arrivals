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
  Compound primary key `[operator, stopId]`; index on `geohash` alone so one
  range lookup per cell returns all operators. Query 1–9 covering cells for
  25–100 m, then haversine-filter and sort by distance.
- **Stop data flow:** scheduled backend crawler → static latest-per-operator
  stop files + manifest → app downloads an operator's file only when the
  manifest `updatedAt` is later than its last stored update time → verifies
  downloaded `sha256` → replaces that operator's local records (delete +
  re-add) and updates meta.
- **ETAs:** fetched live by the app directly from operator APIs; all four APIs
  send `access-control-allow-origin: *`.
- **Crawler concurrency:** operator adapters run in parallel (bounded by
  `operatorConcurrency`, default 4), each with bounded request concurrency
  (default 4). Every crawl fetches fresh stop data from all operators; there
  is no persistent crawler-side stop cache. Set `--operator-concurrency 1` to
  serialize operators if rate-limited.

## Approaches considered

1. **Runtime backend API** — server queries operators and serves the app.
   Rejected: user does not want to run a server.
2. **Client-side crawl + IndexedDB index** — every device crawls operator APIs.
   Rejected after estimating cold rebuild ~8,500 requests / ~10–16 min on
   Wi-Fi (20–35 min on mobile), especially Citybus/GMB stop-detail calls.
3. **Scheduled backend crawler + static snapshots (chosen)** — crawler runs
   periodically (e.g. daily CI/cron), publishes latest JSON per operator +
   manifest to static hosting; client downloads and indexes locally. Best
   balance of freshness, cost, and zero runtime server.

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
- Backend crawler fetches fresh stop data on every crawl; there is no
  persistent crawler-side stop cache (cache is not on device side).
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

IDs collide across operators, so the key is the compound `(operator, stopId)`;
no separate `id` field is stored. If a UI needs a single string key, derive
`${operator}:${stopId}` on demand.

## Static snapshot layout

```text
/stops/manifest.json
/stops/kmb.json
/stops/ctb.json
/stops/nlb.json
/stops/gmb.json
```

Each operator file is `{ operator, stops }` with no timestamps.

Manifest is a direct map from operator to entry:

```json
{
  "kmb": {
    "count": 7012,
    "sha256": "<64-hex sha256 of kmb.json bytes>",
    "updatedAt": "2026-12-17T18:17:00.000Z"
  }
}
```

- Only the latest file per operator is kept; no versioned directories.
  Rollback relies on git history/redeploy.
- Fetch the manifest with no-cache revalidation. Fixed operator paths are
  requested with `?v=<sha256>` to bust browser/CDN caching.
- Backend crawl runs periodically (default daily). After crawling an operator,
  compare the new file hash with the previous manifest entry:
  - Same hash → do nothing (no file rewrite, entry and `updatedAt` unchanged).
  - Different hash → atomically replace `<operator>.json` and update
    `{ count, sha256, updatedAt }` in the manifest.
  - First run / missing operator entry → write file and add entry.
  - Failed operator → keep its previous manifest entry and file untouched.
- Publish order: changed operator files first, manifest last via temp file +
  rename. The manifest is only rewritten when it has no previous version or
  at least one operator entry changed.

## Client storage and query

IndexedDB stores:

- `stops`: keyPath `["operator", "stopId"]` (compound primary key); index
  `byGeohash` on `"geohash"` (not compound with operator, so a cell lookup
  returns stops from all operators in one query).
- `meta`: keyed by operator, storing the server `updatedAt` applied during the
  last successful update, `sha256`, stop count, and last successful check time.

No `datasetId` or staging dataset is used. Update flow:

1. On app open (at most once per day) and on manual refresh, fetch manifest
   with no-cache revalidation.
2. For each operator in the manifest, compare `entry.updatedAt` with
   `meta[operator]?.updatedAt`. Download `stops/<operator>.json?v=<entry.sha256>`
   only when there is no local meta for that operator or the server
   `entry.updatedAt` is **later** than the last stored update time
   (`Date.parse(entry.updatedAt) > Date.parse(meta[operator].updatedAt)`).
   If the server timestamp is the same or older, skip entirely (no download,
   no IndexedDB writes; optionally update last checked time).
3. After download, compute the SHA-256 of the downloaded bytes. If it does not
   match `entry.sha256`, discard the download and keep the previous data.
4. If it matches:
   - If `meta[operator].sha256 === entry.sha256`, content is identical; only
     update meta `updatedAt`/count (no stop rewrite).
   - Otherwise parse/validate the file, then in one `readwrite` IndexedDB
     transaction over `stops` + `meta`: delete all existing records for that
     operator, add the new batch, and update that operator's meta (`updatedAt`,
     `sha256`, count). If the transaction aborts (error/quota), IndexedDB rolls
     it back and the previous batch remains.
5. Only operators whose data changed are replaced; other operators stay intact.

Query:

1. Compute bounding box for selected radius `r` (25–100 m).
2. Enumerate p7 geohash cells overlapping the bbox (1–9 cells for 25–100 m,
   up to 16 at 200 m).
3. For each cell, run one index range query on `byGeohash` with
   `IDBKeyRange.bound(cell, cell + "\uffff")`; this returns stops from all
   operators in that cell. Collect candidates (filter by enabled operators in
   memory if the UI later supports operator toggles).
4. Haversine filter `distance <= r`, sort ascending.

Storage safety: call `navigator.storage.persist()` after install; handle
`QuotaExceededError` and eviction by re-downloading snapshot. 3–5 MB is far
below iOS Safari limits (iOS 17+ allows a large fraction of free disk; old
iOS had ~1 GB per-origin baseline).

## Tech stack

- TypeScript + Vite, PWA via `vite-plugin-pwa`.
- IndexedDB via `idb`.
- Tests: Vitest + `fake-indexeddb` for client; Vitest with fake fetch for
  crawler.
- Crawler: Node 20+ CLI script, no runtime server; scheduled via CI/cron.
- Suggested layout:

```text
src/shared/          # types, geohash encode/cover helpers
src/crawler/         # HTTP, operator adapters, normalize, snapshot, CLI
src/app/             # PWA UI, IndexedDB, ETA adapters, nearby query
public/stops/        # generated manifest + latest per-operator snapshots (or deploy dir)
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

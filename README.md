# HK Bus Arrivals

A Progressive Web App (PWA) that uses your current location to find nearby Hong Kong bus stops and show live arrival times (ETAs).

> **Status:** Stops crawler implemented; PWA client not yet started.

## Planned features

- Get current location using the browser Geolocation API.
- Find bus stops within a user-selectable radius of **25–100 m** (default **50 m**).
- Show live ETAs from all four operators:
  - KMB / LWB
  - Citybus
  - NLB
  - GMB (green minibus)
- Common stop schema across operators.
- Installable offline-capable PWA with no runtime backend server.

## Architecture

```text
Scheduled crawler (Node/TypeScript CLI, CI/cron)
        │
        ▼
Static snapshot files on static hosting
  /stops/manifest.json
  /stops/kmb.json
  /stops/ctb.json
  /stops/nlb.json
  /stops/gmb.json
        │
        ▼
PWA checks manifest → downloads changed files → rebuilds IndexedDB index atomically
        │
        ▼
Nearby stop query (p7 geohash index + haversine filter) → live ETA requests to operator APIs
```

### Key decisions

- **Fixed p7 geohash** on every stop (~153 m × 141 m cell in Hong Kong). The search radius is a runtime setting; changing it does not require re-indexing.
- **IndexedDB** stores stop records and the spatial index. The dataset is small (~15k stops, ~3–5 MB), well within iOS Safari limits.
- **Stop data flow:** a scheduled backend job crawls online sources, keeps only the latest stop file per operator, and updates the manifest entry (`count`, `sha256`, `updatedAt`) only when that operator's content hash changes. The app downloads an operator's file only when its manifest `updatedAt` is later than the operator's last stored update time (or no local data exists), then verifies the downloaded bytes against `sha256` before replacing that operator's records atomically.
- **ETAs are queried live from the browser** directly against operator APIs (all support CORS).
- **Fresh stop data every crawl:** each scheduled crawl fetches stops and per-stop details for all operators from source; there is no persistent crawler cache.
- **Tech stack:** TypeScript, Vite, `vite-plugin-pwa`, `idb`, Vitest.

## Documentation

- [HK bus ETA APIs reference](docs/hk-bus-eta-apis.md) — verified endpoints, response shapes, quirks, and crawl notes for KMB/LWB, Citybus, NLB, and GMB.
- [Design document](docs/superpowers/specs/2026-12-17-bus-arrivals-design.md) — goals, constraints, architecture, schema, and open items.
- [Stops crawler implementation plan](docs/superpowers/plans/2026-12-17-stops-crawler.md) — step-by-step TDD plan for the backend stop crawler and snapshot publisher.
- Operator API reference PDFs live in [`docs/`](docs/).

## Repository layout

```text
.github/workflows/    Scheduled stop crawler workflow
docs/                 API research, specifications, design and plan documents
src/shared/           Shared types, geohash helpers
src/crawler/          HTTP client, operator adapters, snapshot writer, CLI
tests/                Vitest tests
count_stops.sh        Helper script that counts stops per operator from public APIs
README.md
```

Planned application layout (not yet created):

```text
src/app/              PWA UI, IndexedDB storage, nearby query, ETA adapters
public/stops/         Generated static stop snapshots and manifest
```

## Roadmap

1. Core: shared schema and geohash, crawler and static snapshot publisher.
2. Client core: IndexedDB stop index, nearby-stop query, KMB end-to-end flow.
3. Add NLB, Citybus, and GMB adapters/ETA adapters on the same schema.
4. PWA shell, offline/service worker behaviour, refresh UX, UI polish.

## Prerequisites

- Node.js 20+
- npm

Development commands:

```bash
npm install
npm test
npm run typecheck
npm run crawl -- --out public/stops
```

## License

Licensed under the [Creative Commons Attribution-NonCommercial 4.0 International License (CC BY-NC 4.0)](LICENSE).

You may share and adapt the project's original code and documentation for non-commercial purposes, provided you give appropriate credit and indicate changes. Third-party API data, operator materials, and reference documents remain the property of their respective owners and are not covered by this license.

## Disclaimer

HK Bus Arrivals is an independent, unofficial project and is not affiliated with or endorsed by any bus operator, the Transport Department, or DATA.GOV.HK. Stop and ETA data come from third-party public APIs and may be delayed, inaccurate, or unavailable. The software is provided "as is" without warranty of any kind; use it at your own risk.

See [DISCLAIMER.md](DISCLAIMER.md) for the full disclaimer.

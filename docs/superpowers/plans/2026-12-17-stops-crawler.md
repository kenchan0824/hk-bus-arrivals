# Stops Crawler Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a scheduled Node/TypeScript crawler that fetches stops from all four Hong Kong bus operators, normalizes them into the common `Stop` schema with fixed p7 geohashes, and publishes the latest static stop file per operator plus a manifest.

**Architecture:** A CLI crawler (`src/crawler/cli.ts`) runs operator adapters in parallel (bounded by operator concurrency, with each adapter using bounded request concurrency), fetches fresh stop data on every crawl, normalizes/dedupes/validates records, and writes latest-only per-operator JSON files at `<operator>.json` plus an atomically replaced `manifest.json`. Only operators whose content hash changed are written and get a new manifest entry/`updatedAt`; unchanged operators are skipped entirely, and failed operators keep their previous entry and file. A GitHub Actions cron job runs the crawler periodically and commits changed snapshots for static hosting.

**Tech Stack:** TypeScript, Node 20+ (built-in `fetch`), `tsx` for CLI execution, Vitest for tests, `node:crypto` for hashing.

**Spec:** `docs/superpowers/specs/2026-12-17-bus-arrivals-design.md`

## Global Constraints

- Operators: `"kmb" | "ctb" | "nlb" | "gmb"`.
- Stop IDs are strings; unique key is `${operator}:${stopId}`.
- Coordinates are WGS84 numbers, rounded to 6 decimal places; geohash is fixed **p7**.
- No runtime backend server; output is static files for static hosting.
- Crawler requests must set `Accept: application/json` and a browser-compatible `User-Agent` (KMB returns 403 without one).
- No persistent crawler cache: every crawl fetches fresh stop data for every operator.
- Politeness: max request concurrency 4–6 per adapter; retry only network errors, timeouts, 429, and 5xx.
- Only the latest stop file per operator is kept at `stops/<operator>.json`; there are no versioned directories. `manifest.json` is replaced atomically (temp file + rename) after changed files are written.
- Standard stop file shape: `{ operator, stops }` — no volatile timestamps inside stop files.
- Manifest shape is a direct operator map: `{ kmb?: { count, sha256, updatedAt }, ctb?: ..., nlb?: ..., gmb?: ... }` with no `schemaVersion`, `version`, `url`, or top-level `updatedAt`.
- Client update trigger: per operator, download only when the manifest `updatedAt` is later than the last stored update time (or no local data exists); same/older timestamps skip the download. After downloading, verify the bytes match the manifest `sha256`.
- Test files use fake HTTP responses; no test may make live network requests.

## Review Focus

- KMB returns 403 HTML when the `User-Agent` is wrong, invalid JSON/HTML when blocked, or the endpoint fails transiently → HTTP client retries transient errors and orchestrator fails only that operator without touching its existing manifest entry.
- One operator adapter throws or returns zero stops while others succeed → successful operators still publish; failed operator's previous manifest entry is retained; operator tasks that run in parallel must not reject the whole batch.
- Every crawl fetches fresh stop data for all operators (no persistent cache) → Citybus and GMB refetch each unique stop's detail on each run, picking up renamed, relocated, re-enabled, or disabled stops; no stop data persists between runs.
- Duplicate stop IDs across routes, string coordinates, non-finite/out-of-range coordinates, or empty names → adapters convert types, normalization dedupes keeping first occurrence, drops invalid rows, and reports `skipped`.
- Snapshot write interrupted or unchanged data → manifest is written last via temp+rename only when an entry changed (or on first run), an unchanged operator keeps its entry and neither its file nor the manifest is rewritten, a missing operator file with an unchanged hash is restored without rewriting the manifest, and `.tmp` files are not left behind.

---

### Task 1: Project scaffold, shared types, and p7 geohash

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `vitest.config.ts`
- Create: `.gitignore`
- Create: `src/shared/types.ts`
- Create: `src/shared/geohash.ts`
- Test: `tests/shared/geohash.test.ts`

**Interfaces:**
- Consumes: none.
- Produces:
  - `type Operator = "kmb" | "ctb" | "nlb" | "gmb"`
  - `interface Stop { operator: Operator; stopId: string; nameEn: string; nameTc?: string; nameSc?: string; lat: number; lng: number; geohash: string }`
  - `interface StopFile { operator: Operator; stops: Stop[] }`
  - `interface OperatorManifestEntry { count: number; sha256: string; updatedAt: string }`
  - `type StopsManifest = Partial<Record<Operator, OperatorManifestEntry>>`
  - `encodeGeohash(lat: number, lng: number, precision?: number): string` (default precision 7)

- [ ] **Step 1: Create project config files**

`package.json`:
```json
{
  "name": "hk-bus-arrivals",
  "private": true,
  "type": "module",
  "engines": { "node": ">=20" },
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc --noEmit",
    "crawl": "tsx src/crawler/cli.ts"
  },
  "devDependencies": {
    "@types/node": "^20.14.0",
    "tsx": "^4.16.0",
    "typescript": "^5.5.0",
    "vitest": "^2.0.0"
  }
}
```

`tsconfig.json`: strict TypeScript, `target: "ES2022"`, `module: "ESNext"`, `moduleResolution: "Bundler"`, `types: ["node"]`, `noEmit: true`, include `src` and `tests`.

`vitest.config.ts`: `defineConfig({ test: { environment: "node", include: ["tests/**/*.test.ts"] } })`.

`.gitignore`: `node_modules/`, `dist/`, `coverage/`.

- [ ] **Step 2: Write failing geohash test**

`tests/shared/geohash.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import { encodeGeohash } from "../../src/shared/geohash";

describe("encodeGeohash", () => {
  it("encodes Central, Hong Kong at p7 by default", () => {
    expect(encodeGeohash(22.2783, 114.1747)).toBe("wecnwpe");
  });

  it("supports requested precision", () => {
    expect(encodeGeohash(22.2783, 114.1747, 5)).toBe("wecnw");
    expect(encodeGeohash(22.2783, 114.1747, 6)).toBe("wecnwp");
    expect(encodeGeohash(22.2783, 114.1747, 8)).toBe("wecnwpek");
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm install && npm test -- tests/shared/geohash.test.ts`
Expected: FAIL because `src/shared/geohash.ts` does not exist.

- [ ] **Step 4: Implement types and geohash encoder**

Add the types from the Interfaces block to `src/shared/types.ts`.

`src/shared/geohash.ts`: standard geohash encoding — repeatedly bisect longitude then latitude starting with `[-180, 180]` / `[-90, 90]`, emit bit 1 for upper half and 0 for lower half, group bits in 5s into base32 alphabet `"0123456789bcdefghjkmnpqrstuvwxyz"`, stop when `precision` characters exist; throw `RangeError` if `lat` not in `[-90, 90]`, `lng` not in `[-180, 180]`, or precision not a positive integer.

- [ ] **Step 5: Run tests and typecheck**

Run: `npm test -- tests/shared/geohash.test.ts && npm run typecheck`
Expected: PASS and no type errors.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json vitest.config.ts .gitignore src/shared tests/shared
git commit -m "scaffold project with shared stop types and geohash encoder"
```

---

### Task 2: HTTP client with retries and concurrency helper

**Files:**
- Create: `src/crawler/http.ts`
- Test: `tests/crawler/http.test.ts`

**Interfaces:**
- Consumes: none.
- Produces:
  - `interface HttpClientOptions { fetchImpl?: typeof fetch; maxRetries?: number; timeoutMs?: number; sleep?: (ms: number) => Promise<void> }`
  - `interface HttpClient { getJson<T>(url: string): Promise<T> }`
  - `createHttpClient(options?: HttpClientOptions): HttpClient`
  - `mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]>`

- [ ] **Step 1: Write failing tests**

`tests/crawler/http.test.ts` covers:
- `getJson` returns parsed JSON and sends `Accept: application/json` plus a `User-Agent` starting with `Mozilla/5.0`.
- retries HTTP 500 then succeeds: `fetchImpl` called twice; injected `sleep` receives `250` on first retry; result returned.
- does not retry HTTP 404: `fetchImpl` called once and promise rejects with message containing `HTTP 404`.
- throws after retries exhausted on HTTP 503: with `maxRetries: 2`, `fetchImpl` called 3 times.
- rejects on network error after retries exhausted.
- `mapWithConcurrency([1,2,3,4,5], 2, async ...)` returns results in input order and observed active count never exceeds 2 (use deferred promises or counter).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/http.test.ts`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `src/crawler/http.ts`**

- Headers: `Accept: application/json`, `User-Agent: Mozilla/5.0 (compatible; ArrivalsStopCrawler/1.0)`.
- Defaults: `maxRetries = 3` (retries after initial attempt), `timeoutMs = 15_000`, default `sleep = (ms) => new Promise(r => setTimeout(r, ms))`.
- Backoff delay for retry attempt `n` (0-based): `250 * 2 ** n` ms, capped at `4000`.
- Retry on thrown fetch errors/AbortError, status `429`, or status `500–599`. On final non-2xx throw `Error(\`HTTP ${status} for ${url}\`)`. Parse JSON and let parse errors throw without retry.
- Use `AbortSignal.timeout(timeoutMs)` passed to fetch.
- `mapWithConcurrency`: throw `RangeError` if `limit < 1`; return results in original order; reject on first worker error.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- tests/crawler/http.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/crawler/http.ts tests/crawler/http.test.ts
git commit -m "add retrying HTTP client and concurrency helper"
```

---

### Task 3: Adapter interface and KMB adapter

**Files:**
- Create: `src/crawler/adapters/types.ts`
- Create: `src/crawler/adapters/kmb.ts`
- Test: `tests/crawler/adapters/kmb.test.ts`

**Interfaces:**
- Consumes: `Operator`; `HttpClient`.
- Produces:
  - `interface RawStop { stopId: string; nameEn: string; nameTc?: string; nameSc?: string; lat: number; lng: number }`
  - `interface CrawlContext { getJson<T>(url: string): Promise<T>; concurrency: number }`
  - `interface StopSourceAdapter { operator: Operator; fetchStops(ctx: CrawlContext): Promise<RawStop[]> }`
  - `kmbAdapter: StopSourceAdapter`

- [ ] **Step 1: Write failing KMB adapter test**

Fake `getJson` returns for `https://data.etabus.gov.hk/v1/transport/kmb/stop`:
```ts
{ data: [
  { stop: "S1", name_en: "Central", name_tc: "中環", name_sc: "中环", lat: "22.2819", long: "114.1582" },
  { stop: "S2", name_en: "Admiralty", lat: "22.2780", long: "114.1650" }
] }
```
Assert `kmbAdapter.operator === "kmb"`, result has both stops with string `stopId`, numeric `lat`/`lng` (e.g. `22.2819`, `114.1582`), names mapped, absent optional names are `undefined`. Pass `concurrency: 2`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/crawler/adapters/kmb.test.ts`
Expected: FAIL because modules do not exist.

- [ ] **Step 3: Implement adapter types and KMB adapter**

- Add interfaces to `src/crawler/adapters/types.ts`.
- `kmb.ts` fetches the bulk stop list URL, expects `data` array, maps rows as above (`Number(row.lat)`, `Number(row.long)`), returns `RawStop[]`.

- [ ] **Step 4: Run test and typecheck**

Run: `npm test -- tests/crawler/adapters/kmb.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/crawler/adapters/types.ts src/crawler/adapters/kmb.ts tests/crawler/adapters/kmb.test.ts
git commit -m "add stop source adapter interface and KMB adapter"
```

---

### Task 4: NLB adapter

**Files:**
- Create: `src/crawler/adapters/nlb.ts`
- Test: `tests/crawler/adapters/nlb.test.ts`

**Interfaces:**
- Consumes: `CrawlContext`, `RawStop`, `StopSourceAdapter`, `mapWithConcurrency`.
- Produces: `nlbAdapter: StopSourceAdapter`

- [ ] **Step 1: Write failing NLB test**

Fake `getJson` handles:
- `https://rt.data.gov.hk/v2/transport/nlb/route.php?action=list` → `{ routes: [{ routeId: 1 }, { routeId: 1 }, { routeId: 2 }] }`
- `.../stop.php?action=list&routeId=1` → stops `stopId: 10, stopName_e: "Mui Wo", latitude: "22.26466400", longitude: "114.00155400"` and `stopId: 11` shared
- `.../stop.php?action=list&routeId=2` → includes shared `stopId: 11` and `stopId: 12`, fields `stopName_c`/`stopName_s` mapped to `nameTc`/`nameSc`.

Assert routeId 1 stop list fetched once (not twice), duplicate stop 11 appears once, numeric coords parsed, optional Chinese names mapped.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/crawler/adapters/nlb.test.ts`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `src/crawler/adapters/nlb.ts`**

- Fetch route list, collect unique `String(routeId)` in order.
- For each unique routeId, fetch stop list with `mapWithConcurrency(routeIds, ctx.concurrency, ...)`.
- Map stops using `stopId: String(s.stopId)`, `nameEn: s.stopName_e`, `nameTc: s.stopName_c`, `nameSc: s.stopName_s`, numeric `latitude`/`longitude`.
- Dedupe by `stopId` keeping first occurrence, return sorted by `stopId`.

- [ ] **Step 4: Run test and typecheck**

Run: `npm test -- tests/crawler/adapters/nlb.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/crawler/adapters/nlb.ts tests/crawler/adapters/nlb.test.ts
git commit -m "add NLB stop adapter"
```

---

### Task 5: Citybus adapter

**Files:**
- Create: `src/crawler/adapters/ctb.ts`
- Test: `tests/crawler/adapters/ctb.test.ts`

**Interfaces:**
- Consumes: `CrawlContext`, `RawStop`, `StopSourceAdapter`, `mapWithConcurrency`.
- Produces: `ctbAdapter: StopSourceAdapter`

- [ ] **Step 1: Write failing Citybus tests**

Fake `getJson` handles:
- `https://rt.data.gov.hk/v2/transport/citybus/route/CTB` → `{ data: [{ route: "1" }, { route: "2" }] }`
- route-stops for routes 1 and 2 (inbound/outbound), e.g. route 1 inbound `["002403","002402"]`, route 1 outbound `["002402"]`, route 2 inbound `["002402","009999"]`, route 2 outbound `[]`.
- `https://rt.data.gov.hk/v2/transport/citybus/stop/002403` → `{ data: { stop: "002403", name_en: "Happy Valley (Upper)", name_tc: "跑馬地 (上)", name_sc: "跑马地 (上)", lat: "22.264400182091", long: "114.18864188053" } }`
- similarly for `002402`, `009999`.

Tests:
1. All four route-stop calls made, each unique stop-detail endpoint fetched exactly once, result has 3 stops with numeric coords and names.
2. Fresh details every crawl: second `fetchStops` call fetches every stop-detail endpoint again and reflects updated names/coordinates (no persistent cache).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/adapters/ctb.test.ts`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `src/crawler/adapters/ctb.ts`**

- Fetch route list; unique route strings.
- For each route, fetch both `https://rt.data.gov.hk/v2/transport/citybus/route-stop/CTB/${encodeURIComponent(route)}/inbound` and `.../outbound` with `ctx.concurrency` (2 × routes tasks; tolerate missing `data` as `[]`).
- Collect unique stop IDs in first-seen order.
- For each unique stop ID: fetch `https://rt.data.gov.hk/v2/transport/citybus/stop/${encodeURIComponent(id)}` and map `data` fields to `RawStop` (no caching).
- Return stops sorted by `stopId`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- tests/crawler/adapters/ctb.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/crawler/adapters/ctb.ts tests/crawler/adapters/ctb.test.ts
git commit -m "add Citybus stop adapter"
```

---

### Task 6: GMB adapter

**Files:**
- Create: `src/crawler/adapters/gmb.ts`
- Test: `tests/crawler/adapters/gmb.test.ts`

**Interfaces:**
- Consumes: `CrawlContext`, `RawStop`, `StopSourceAdapter`, `mapWithConcurrency`.
- Produces: `gmbAdapter: StopSourceAdapter`

- [ ] **Step 1: Write failing GMB tests**

Fake responses:
- `https://data.etagmb.gov.hk/route` → `{ data: { routes: { HKI: ["1"], KLN: [] } } }`
- `https://data.etagmb.gov.hk/route/HKI/1` → `{ data: [{ route_id: 100, directions: [{ route_seq: 1 }, { route_seq: 2 }] }] }`
- `/route-stop/100/1` → `{ data: { route_stops: [{ stop_id: 201, name_en: "Stop A", name_tc: "A", name_sc: "A" }, { stop_id: 202, name_en: "Stop B" }] } }`
- `/route-stop/100/2` → `{ data: { route_stops: [{ stop_id: 202, name_en: "Stop B" }, { stop_id: 203, name_en: "Disabled" }] } }`
- `/stop/201` → `{ data: { enabled: true, coordinates: { wgs84: { latitude: 22.1, longitude: 114.1 } } } }`
- `/stop/202` → enabled true coords `22.2, 114.2`
- `/stop/203` → `{ data: { enabled: false, coordinates: { wgs84: { latitude: 22.3, longitude: 114.3 } } } }`

Tests:
1. Results contain stops 201 and 202 (203 skipped because `enabled === false`), names from route-stop, coords from stop detail, each detail endpoint fetched once.
2. Fresh details every crawl: second call fetches every `/stop/{id}` endpoint again and reflects updated names, coordinates, and enabled state (e.g. a previously disabled stop returns).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/adapters/gmb.test.ts`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `src/crawler/adapters/gmb.ts`**

- Fetch `/route`; flatten `data.routes` entries into `(region, routeCode)` pairs.
- For each pair fetch `/route/${region}/${encodeURIComponent(routeCode)}`; for each route in `data[]`, for each direction `route_seq`, fetch `/route-stop/${route_id}/${route_seq}`.
- Collect unique stops by `String(stop_id)`, keeping first `name_en`/`name_tc`/`name_sc` from route-stop list.
- For each unique stop ID: fetch `/stop/${id}`; if `data.enabled === false`, skip; else read `data.coordinates.wgs84.latitude/longitude`, combine with route-stop names, map to `RawStop` (no caching).
- Return stops sorted by `stopId`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- tests/crawler/adapters/gmb.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/crawler/adapters/gmb.ts tests/crawler/adapters/gmb.test.ts
git commit -m "add GMB stop adapter"
```

---

### Task 7: Stop normalization and validation

**Files:**
- Create: `src/crawler/normalize.ts`
- Test: `tests/crawler/normalize.test.ts`

**Interfaces:**
- Consumes: `Operator`, `Stop`, `RawStop`, `encodeGeohash`.
- Produces: `normalizeStops(operator: Operator, raw: RawStop[]): { stops: Stop[]; skipped: number }`

- [ ] **Step 1: Write failing normalization tests**

`tests/crawler/normalize.test.ts` asserts:
- Valid raw stop `{ stopId: "S1", nameEn: " Central ", nameTc: "中環", lat: 22.2819004, lng: 114.1582004 }` with operator `"kmb"` produces `{ operator: "kmb", stopId: "S1", nameEn: "Central", nameTc: "中環", lat: 22.2819, lng: 114.1582, geohash: encodeGeohash(22.2819, 114.1582, 7) }` (no `id` field), `skipped: 0`.
- Duplicate `stopId` keeps first occurrence (second with different name ignored), `skipped` does not count duplicates? Decide: duplicates are ignored without incrementing `skipped`; only invalid rows increment `skipped`. Test expects `skipped` count for invalid rows only.
- Rows dropped and counted in `skipped`: `lat: 91`, `lng: -181`, `lat: NaN`, empty/whitespace `stopId`, no usable name (`nameEn/nameTc/nameSc` missing/blank).
- Falls back to `nameTc` when `nameEn` blank; output stops sorted by `stopId`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/normalize.test.ts`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `src/crawler/normalize.ts`**

- For each raw row: trim `stopId`, reject empty; resolve name: trim non-empty first of `nameEn`, `nameTc`, `nameSc` (allowing empty string if none? reject if all blank); validate finite lat in `[-90,90]`, lng in `[-180,180]`; round `lat`/`lng` with `Number(v.toFixed(6))`.
- Skip invalid (increment `skipped`); dedupe by `stopId` keeping first; build `geohash: encodeGeohash(lat, lng, 7)` (no `id` field); sort by `stopId` (string `<`/`>`).
- Keep `nameTc`/`nameSc` only when non-empty after trim.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- tests/crawler/normalize.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/crawler/normalize.ts tests/crawler/normalize.test.ts
git commit -m "normalize and validate crawler stops with p7 geohash"
```

---

### Task 8: Snapshot and manifest writer

**Files:**
- Create: `src/crawler/snapshot.ts`
- Test: `tests/crawler/snapshot.test.ts`

**Interfaces:**
- Consumes: `Operator`, `Stop`, `StopFile`, `OperatorManifestEntry`, `StopsManifest`, `node:fs/promises`, `node:crypto`.
- Produces:
  - `interface BuiltStopFile { file: StopFile; bytes: string; sha256: string }`
  - `buildStopFile(operator: Operator, stops: Stop[]): BuiltStopFile`
  - `readManifest(outDir: string): Promise<StopsManifest | null>`
  - `writeSnapshot(outDir: string, updates: Partial<Record<Operator, Stop[]>>, now?: Date): Promise<StopsManifest>`

- [ ] **Step 1: Write failing snapshot tests**

Use temp directories. Assertions:
- `buildStopFile("kmb", stops)` serializes `{ operator: "kmb", stops }` as compact JSON (`JSON.stringify`), `sha256` is 64 hex chars matching actual sha256 of `bytes`; building same stops twice gives identical bytes/hash; changing a stop name changes the hash.
- `writeSnapshot(out, { kmb: stops }, new Date("2026-12-17T00:00:00Z"))` writes `kmb.json` whose contents equal `bytes`, and `manifest.json` equal to `{ kmb: { count, sha256, updatedAt: "2026-12-17T00:00:00.000Z" } }`.
- Calling `writeSnapshot` again with same kmb stops and a later date leaves the operator file and manifest untouched (mtimes unchanged) and returns the same manifest.
- If `kmb.json` is deleted while the hash is unchanged, `writeSnapshot` restores it without rewriting the manifest.
- Updating only `ctb` with a later date keeps the kmb entry untouched, adds the ctb entry, and writes only the changed operator file.
- Updating kmb content changes its `sha256` and `updatedAt`.
- Empty updates are ignored; a first run still writes `{}` to `manifest.json`.
- `readManifest` missing dir/file returns `null`; malformed JSON or invalid entries/old manifest shape throws.
- After successful write, no `.tmp` files remain in `outDir` and no versioned directories exist.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/snapshot.test.ts`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `src/crawler/snapshot.ts`**

- `buildStopFile`: `bytes = JSON.stringify({ operator, stops })`; `sha256` = 64-char hex SHA-256 of `bytes`.
- `readManifest`: return `null` for `ENOENT`; otherwise parse JSON and validate it is an object whose keys are known operators and whose entries each have a non-negative integer `count`, 64-char lowercase hex `sha256`, and valid date-string `updatedAt` (throw on malformed/old-shape existing manifest to avoid corrupting it).
- `writeSnapshot`:
  1. `mkdir(outDir, { recursive: true })`; read previous manifest (treat `null` as `{}`).
  2. For each operator in `updates` with `stops.length > 0` (empty updates ignored), build the file.
     - If `previous[operator].sha256 === built.sha256`: leave the entry untouched; write `<operator>.json` (temp + rename) only if the file is missing.
     - Otherwise: write `<operator>.json` (temp + rename), set `manifest[operator] = { count: stops.length, sha256: built.sha256, updatedAt: (now ?? new Date()).toISOString() }`, and mark changed.
  3. If there was no previous manifest or any operator changed, write `${outDir}/manifest.json.tmp` then rename to `manifest.json`; otherwise do not touch `manifest.json`. Return the manifest.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- tests/crawler/snapshot.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/crawler/snapshot.ts tests/crawler/snapshot.test.ts
git commit -m "write latest-only stop snapshots and atomic manifest"
```

---

### Task 9: Crawler orchestrator and CLI

**Files:**
- Create: `src/crawler/crawler.ts`
- Create: `src/crawler/cli.ts`
- Test: `tests/crawler/crawler.test.ts`
- Test: `tests/crawler/cli.test.ts`

**Interfaces:**
- Consumes: all adapters, `HttpClient`, `createHttpClient`, `normalizeStops`, `writeSnapshot`, `readManifest`, types.
- Produces:
  - `interface CrawlOptions { outDir: string; operators?: Operator[]; concurrency?: number; operatorConcurrency?: number; adapters?: Partial<Record<Operator, StopSourceAdapter>>; createHttpClient?: () => HttpClient; now?: () => Date }`
  - `type OperatorOutcome = { operator: Operator; ok: true; count: number; sha256: string } | { operator: Operator; ok: false; error: string }`
  - `interface CrawlSummary { manifest: StopsManifest; outcomes: OperatorOutcome[] }`
  - `crawlAndPublish(options: CrawlOptions): Promise<CrawlSummary>`
  - `parseArgs(argv: string[]): { outDir: string; operators: Operator[]; concurrency: number; operatorConcurrency: number; help: boolean }`

- [ ] **Step 1: Write failing orchestrator tests**

`tests/crawler/crawler.test.ts` uses temp dirs, fake adapters, and a seed manifest written by `writeSnapshot`:
- all operators succeed → outcomes all `ok: true`, manifest contains entries/files for each.
- operators run in parallel: two fake adapters each wait on a shared barrier that only resolves once both have started; with default options both complete (a sequential orchestrator would deadlock/time out). Outcomes remain in requested operator order.
- `operatorConcurrency: 1` runs adapters one at a time (track start/finish order).
- one adapter throws while another succeeds → successful operator updated; failed operator's previous manifest entry preserved; outcome for failed is `{ ok: false, error: <message> }`; previously unchanged operator entry untouched; parallel sibling still publishes.
- adapter returns `[]` → treated as failure (`ok: false`), existing entry preserved.
- `operators: ["kmb"]` only runs kmb adapter.

`tests/crawler/cli.test.ts` asserts:
- `parseArgs([])` → `{ outDir: "public/stops", operators: ["kmb","ctb","nlb","gmb"], concurrency: 4, operatorConcurrency: 4, help: false }`.
- `parseArgs(["--out","dist/stops","--operators","nlb,kmb","--concurrency","6","--operator-concurrency","2"])` overrides values (operator order `["nlb","kmb"]` as provided).
- `--cache` is rejected as an unknown flag (removed with the persistent cache).
- invalid operator throws error containing `Unknown operator`.
- `parseArgs(["--help"])` sets `help: true`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/crawler.test.ts tests/crawler/cli.test.ts`
Expected: FAIL because modules do not exist.

- [ ] **Step 3: Implement `src/crawler/crawler.ts`**

- Default adapter map: `{ kmb: kmbAdapter, ctb: ctbAdapter, nlb: nlbAdapter, gmb: gmbAdapter }`. Default operators: `["kmb","ctb","nlb","gmb"]`; default per-adapter request `concurrency: 4`; default `operatorConcurrency: 4`.
- Create `http = (options.createHttpClient ?? createHttpClient)()`.
- Run requested operators **in parallel** with `mapWithConcurrency(requestedOperators, operatorConcurrency, async (operator) => { ... })`. Each worker catches its own errors and returns `{ outcome, stops? }` so one failure never rejects the batch; `mapWithConcurrency` preserves outcome order matching the requested operator list.
  - Worker: if no adapter, return `{ outcome: { operator, ok: false, error: ... } }`; call `adapter.fetchStops({ getJson: (url) => http.getJson(url), concurrency })`; `normalizeStops(operator, raw)`; if `stops.length === 0` throw `Error("No stops returned")`; compute `built = buildStopFile(operator, stops)` for the outcome hash; return `{ outcome: { operator, ok: true, count: stops.length, sha256: built.sha256 }, stops }`.
  - No persistent state is shared between workers or runs; every crawl fetches fresh stop data from the operator APIs.
  - Note: total in-flight requests can reach `operatorConcurrency × concurrency` (default 16), spread across three hostnames (Citybus and NLB share `rt.data.gov.hk`); users can pass `--operator-concurrency 1` to serialize operators or lower `--concurrency` if rate-limited.
- After all workers settle, build `updates` from successful results and call `manifest = await writeSnapshot(outDir, updates, now?.())`; return `{ manifest, outcomes }` in requested order.

- [ ] **Step 4: Implement `src/crawler/cli.ts`**

- Parse `--out`, `--operators` (comma-separated), `--concurrency` (positive integer), `--operator-concurrency` (positive integer, default 4), `--help`; throw on unknown flags/operators.
- `main()`: if help print usage lines and exit 0; else run `crawlAndPublish`, print one line per outcome (`kmb ok 7012 stops` or `ctb failed: ...`), print `manifest updatedAt` as the latest per-operator `updatedAt` (or `none` if empty), exit 1 if any `ok: false`, else 0. Only invoke `main()` when executed directly (`import.meta.url` check) so tests can import `parseArgs`.

- [ ] **Step 5: Run tests, typecheck, and help smoke test**

Run: `npm test -- tests/crawler/crawler.test.ts tests/crawler/cli.test.ts && npm run typecheck && npm run crawl -- --help`
Expected: tests PASS, typecheck PASS, help prints usage and exits 0.

- [ ] **Step 6: Commit**

```bash
git add src/crawler/crawler.ts src/crawler/cli.ts tests/crawler/crawler.test.ts tests/crawler/cli.test.ts
git commit -m "add crawler orchestrator and CLI"
```

---

### Task 10: Scheduled GitHub Actions update job

**Files:**
- Create: `.github/workflows/update-stops.yml`

**Interfaces:**
- Consumes: `npm test`, `npm run crawl -- --out public/stops`.
- Produces: scheduled workflow committing updated `public/stops` snapshot when data changes.

- [ ] **Step 1: Add workflow**

`.github/workflows/update-stops.yml`:
- Trigger: `schedule` cron `"17 18 * * *"` (02:17 Hong Kong) and `workflow_dispatch`.
- `permissions: contents: write`; `concurrency: { group: update-stops, cancel-in-progress: false }`.
- Job on `ubuntu-latest`: checkout, `actions/setup-node@v4` with node 20 and npm cache, `npm ci`, `npm test`, then crawl with `id: crawl` and `continue-on-error: true` running `npm run crawl -- --out public/stops` (no stop-detail cache restore/save steps; every crawl fetches fresh data).
- Commit step: runs even when the crawl step fails, so successful operators' snapshots publish while failed operators keep their previous manifest entries. Configure bot user (`github-actions[bot]`), skip cleanly if `public/stops` does not exist, `git add public/stops`, if `git diff --cached --quiet` skip commit, else commit `chore: update bus stop snapshot` and `git push`.
- Final step: `if: steps.crawl.outcome == 'failure'` exits 1 so the workflow run is marked failed after committing successful operators.

- [ ] **Step 2: Verify workflow structure**

Run:
```bash
grep -q 'cron: "17 18 \* \* \*"' .github/workflows/update-stops.yml && \
grep -q 'id: crawl' .github/workflows/update-stops.yml && \
grep -q 'continue-on-error: true' .github/workflows/update-stops.yml && \
grep -q 'npm run crawl -- --out public/stops' .github/workflows/update-stops.yml && \
grep -q 'git diff --cached --quiet' .github/workflows/update-stops.yml && \
grep -q "steps.crawl.outcome == 'failure'" .github/workflows/update-stops.yml && \
! grep -q 'actions/cache' .github/workflows/update-stops.yml && echo "workflow ok"
```
Expected: prints `workflow ok`.

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/update-stops.yml
git commit -m "schedule stop snapshot crawler"
```

Note: this assumes the static host deploys from the repository (or auto-builds on push). If the chosen host uses direct upload/CLI deploy, replace the commit/push step with that host's deploy command; the crawler CLI output path stays the same.

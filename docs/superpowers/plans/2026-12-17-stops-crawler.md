# Stops Crawler Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a scheduled Node/TypeScript crawler that fetches stops from all four Hong Kong bus operators, normalizes them into the common `Stop` schema with fixed p7 geohashes, and publishes versioned static snapshot files plus a manifest.

**Architecture:** A CLI crawler (`src/crawler/cli.ts`) loads a file-backed stop-detail cache, runs operator adapters in parallel (bounded by operator concurrency, with each adapter using bounded request concurrency), normalizes/dedupes/validates records, and writes immutable per-operator JSON files under `v/<version>/` plus an atomically replaced `manifest.json`. Successful operators update their manifest entries; failed operators keep their previous entry. A GitHub Actions cron job runs the crawler periodically and commits changed snapshots for static hosting.

**Tech Stack:** TypeScript, Node 20+ (built-in `fetch`), `tsx` for CLI execution, Vitest for tests, `node:crypto` for hashing.

**Spec:** `docs/superpowers/specs/2026-12-17-bus-arrivals-design.md`

## Global Constraints

- Operators: `"kmb" | "ctb" | "nlb" | "gmb"`.
- Stop IDs are strings; unique key is `${operator}:${stopId}`.
- Coordinates are WGS84 numbers, rounded to 6 decimal places; geohash is fixed **p7**.
- No runtime backend server; output is static files for static hosting.
- Crawler requests must set `Accept: application/json` and a browser-compatible `User-Agent` (KMB returns 403 without one).
- Politeness: max request concurrency 4–6 per adapter; retry only network errors, timeouts, 429, and 5xx.
- Versioned snapshot files are content-addressed and immutable; `manifest.json` is replaced atomically (temp file + rename) after files are written.
- Standard stop file shape: `{ schemaVersion: 1, operator, stops }` — no volatile timestamps inside versioned files.
- Test files use fake HTTP responses; no test may make live network requests.

## Review Focus

- KMB returns 403 HTML when the `User-Agent` is wrong, invalid JSON/HTML when blocked, or the endpoint fails transiently → HTTP client retries transient errors and orchestrator fails only that operator without touching its existing manifest entry.
- One operator adapter throws or returns zero stops while others succeed → successful operators still publish; failed operator's previous manifest entry is retained; operator tasks that run in parallel must not reject the whole batch.
- Corrupt or missing stop-detail cache file → cache loads as empty without crashing; crawler refetches missing details and later saves valid JSON; concurrent operators sharing the cache must not race on its temp file (save once after all operators settle).
- Duplicate stop IDs across routes, string coordinates, non-finite/out-of-range coordinates, or empty names → adapters convert types, normalization dedupes keeping first occurrence, drops invalid rows, and reports `skipped`.
- Snapshot write interrupted or unchanged data → manifest is written last via temp+rename, unchanged operator keeps its entry/version, and `.tmp` files are not left behind.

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
  - `interface Stop { id: string; operator: Operator; stopId: string; nameEn: string; nameTc?: string; nameSc?: string; lat: number; lng: number; geohash: string }`
  - `interface StopFile { schemaVersion: 1; operator: Operator; stops: Stop[] }`
  - `interface OperatorManifestEntry { version: string; url: string; count: number; sha256: string; sourceGeneratedAt?: string }`
  - `interface StopsManifest { schemaVersion: 1; updatedAt: string; operators: Partial<Record<Operator, OperatorManifestEntry>> }`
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

`.gitignore`: `node_modules/`, `.cache/`, `dist/`, `coverage/`.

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

### Task 3: File-backed stop-detail cache

**Files:**
- Create: `src/crawler/cache.ts`
- Test: `tests/crawler/cache.test.ts`

**Interfaces:**
- Consumes: `Operator` from `src/shared/types.ts`.
- Produces:
  - `interface StopDetails { nameEn: string; nameTc?: string; nameSc?: string; lat: number; lng: number }`
  - `class StopDetailCache { constructor(filePath: string); load(): Promise<void>; get(operator: Operator, stopId: string): StopDetails | undefined; set(operator: Operator, stopId: string, details: StopDetails): void; save(): Promise<void> }`

- [ ] **Step 1: Write failing tests**

`tests/crawler/cache.test.ts` (use `mkdtemp(join(tmpdir(), "stops-cache-"))`):
- missing file → `load()` resolves, `get("ctb", "002403")` is `undefined`.
- `set` then `save` then new instance `load` → `get` returns the stored details unchanged.
- corrupt JSON file (`"{not json"`) → `load()` resolves and cache is empty.
- keys are separated by operator: `set("ctb","1",a)` and `set("gmb","1",b)` keep both.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/cache.test.ts`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `src/crawler/cache.ts`**

- Key format `${operator}:${stopId}` in an internal `Record<string, StopDetails>`.
- On-disk file is JSON of that record (wrapper `{ schemaVersion: 1, entries: Record<string, StopDetails> }` preferred). `load` missing or invalid structure → reset to empty entries without throwing; ignore individual invalid entries.
- `save`: `mkdir(dirname(filePath), { recursive: true })`, write to `${filePath}.tmp`, then `rename` over `filePath`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- tests/crawler/cache.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/crawler/cache.ts tests/crawler/cache.test.ts
git commit -m "add file-backed stop detail cache"
```

---

### Task 4: Adapter interface and KMB adapter

**Files:**
- Create: `src/crawler/adapters/types.ts`
- Create: `src/crawler/adapters/kmb.ts`
- Test: `tests/crawler/adapters/kmb.test.ts`

**Interfaces:**
- Consumes: `Operator`; `HttpClient`; `StopDetailCache`.
- Produces:
  - `interface RawStop { stopId: string; nameEn: string; nameTc?: string; nameSc?: string; lat: number; lng: number }`
  - `interface CrawlContext { getJson<T>(url: string): Promise<T>; cache: StopDetailCache; concurrency: number }`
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
Assert `kmbAdapter.operator === "kmb"`, result has both stops with string `stopId`, numeric `lat`/`lng` (e.g. `22.2819`, `114.1582`), names mapped, absent optional names are `undefined`. Pass a dummy cache (real `StopDetailCache` in temp dir) and `concurrency: 2`.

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

### Task 5: NLB adapter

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

### Task 6: Citybus adapter with stop-detail cache

**Files:**
- Create: `src/crawler/adapters/ctb.ts`
- Test: `tests/crawler/adapters/ctb.test.ts`

**Interfaces:**
- Consumes: `CrawlContext`, `RawStop`, `StopSourceAdapter`, `mapWithConcurrency`, `StopDetailCache`.
- Produces: `ctbAdapter: StopSourceAdapter`

- [ ] **Step 1: Write failing Citybus tests**

Fake `getJson` handles:
- `https://rt.data.gov.hk/v2/transport/citybus/route/CTB` → `{ data: [{ route: "1" }, { route: "2" }] }`
- route-stops for routes 1 and 2 (inbound/outbound), e.g. route 1 inbound `["002403","002402"]`, route 1 outbound `["002402"]`, route 2 inbound `["002402","009999"]`, route 2 outbound `[]`.
- `https://rt.data.gov.hk/v2/transport/citybus/stop/002403` → `{ data: { stop: "002403", name_en: "Happy Valley (Upper)", name_tc: "跑馬地 (上)", name_sc: "跑马地 (上)", lat: "22.264400182091", long: "114.18864188053" } }`
- similarly for `002402`, `009999`.

Tests:
1. Empty cache: all four route-stop calls made, each unique stop-detail endpoint fetched exactly once, result has 3 stops with numeric coords and names.
2. Cache reuse: same fake cache instance after first call; second `fetchStops` throws if any `stop/{id}` URL is requested and returns stops from cache. (Cache is not auto-saved by adapter; test uses in-memory cache instance.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/adapters/ctb.test.ts`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `src/crawler/adapters/ctb.ts`**

- Fetch route list; unique route strings.
- For each route, fetch both `https://rt.data.gov.hk/v2/transport/citybus/route-stop/CTB/${encodeURIComponent(route)}/inbound` and `.../outbound` with `ctx.concurrency` (2 × routes tasks; tolerate missing `data` as `[]`).
- Collect unique stop IDs in first-seen order.
- For each unique stop ID: check `ctx.cache.get("ctb", id)`; if hit map to `RawStop`; else fetch `https://rt.data.gov.hk/v2/transport/citybus/stop/${encodeURIComponent(id)}`, map `data` fields, `ctx.cache.set("ctb", id, details)`.
- Return stops sorted by `stopId`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- tests/crawler/adapters/ctb.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/crawler/adapters/ctb.ts tests/crawler/adapters/ctb.test.ts
git commit -m "add Citybus stop adapter with detail cache"
```

---

### Task 7: GMB adapter with stop-detail cache

**Files:**
- Create: `src/crawler/adapters/gmb.ts`
- Test: `tests/crawler/adapters/gmb.test.ts`

**Interfaces:**
- Consumes: `CrawlContext`, `RawStop`, `StopSourceAdapter`, `mapWithConcurrency`, `StopDetailCache`.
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
1. Empty cache: results contain stops 201 and 202 (203 skipped because `enabled === false`), names from route-stop, coords from stop detail, each detail endpoint fetched once.
2. Cache reuse: second call with same cache throws if `/stop/{id}` is requested; still returns 201/202.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/adapters/gmb.test.ts`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `src/crawler/adapters/gmb.ts`**

- Fetch `/route`; flatten `data.routes` entries into `(region, routeCode)` pairs.
- For each pair fetch `/route/${region}/${encodeURIComponent(routeCode)}`; for each route in `data[]`, for each direction `route_seq`, fetch `/route-stop/${route_id}/${route_seq}`.
- Collect unique stops by `String(stop_id)`, keeping first `name_en`/`name_tc`/`name_sc` from route-stop list.
- For each unique stop ID: cache hit → map to `RawStop`; else fetch `/stop/${id}`; if `data.enabled === false`, skip and do not cache (or cache skip? keep simple: skip without caching detail); else read `data.coordinates.wgs84.latitude/longitude`, cache `set("gmb", id, details)`, map to `RawStop`.
- Return stops sorted by `stopId`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- tests/crawler/adapters/gmb.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/crawler/adapters/gmb.ts tests/crawler/adapters/gmb.test.ts
git commit -m "add GMB stop adapter with detail cache"
```

---

### Task 8: Stop normalization and validation

**Files:**
- Create: `src/crawler/normalize.ts`
- Test: `tests/crawler/normalize.test.ts`

**Interfaces:**
- Consumes: `Operator`, `Stop`, `RawStop`, `encodeGeohash`.
- Produces: `normalizeStops(operator: Operator, raw: RawStop[]): { stops: Stop[]; skipped: number }`

- [ ] **Step 1: Write failing normalization tests**

`tests/crawler/normalize.test.ts` asserts:
- Valid raw stop `{ stopId: "S1", nameEn: " Central ", nameTc: "中環", lat: 22.2819004, lng: 114.1582004 }` with operator `"kmb"` produces `{ id: "kmb:S1", operator: "kmb", stopId: "S1", nameEn: "Central", nameTc: "中環", lat: 22.2819, lng: 114.1582, geohash: encodeGeohash(22.2819, 114.1582, 7) }`, `skipped: 0`.
- Duplicate `stopId` keeps first occurrence (second with different name ignored), `skipped` does not count duplicates? Decide: duplicates are ignored without incrementing `skipped`; only invalid rows increment `skipped`. Test expects `skipped` count for invalid rows only.
- Rows dropped and counted in `skipped`: `lat: 91`, `lng: -181`, `lat: NaN`, empty/whitespace `stopId`, no usable name (`nameEn/nameTc/nameSc` missing/blank).
- Falls back to `nameTc` when `nameEn` blank; output stops sorted by `stopId`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/normalize.test.ts`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `src/crawler/normalize.ts`**

- For each raw row: trim `stopId`, reject empty; resolve name: trim non-empty first of `nameEn`, `nameTc`, `nameSc` (allowing empty string if none? reject if all blank); validate finite lat in `[-90,90]`, lng in `[-180,180]`; round `lat`/`lng` with `Number(v.toFixed(6))`.
- Skip invalid (increment `skipped`); dedupe by `stopId` keeping first; build `id`, `geohash: encodeGeohash(lat, lng, 7)`; sort by `stopId` (string `<`/`>`).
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

### Task 9: Snapshot and manifest writer

**Files:**
- Create: `src/crawler/snapshot.ts`
- Test: `tests/crawler/snapshot.test.ts`

**Interfaces:**
- Consumes: `Operator`, `Stop`, `StopFile`, `OperatorManifestEntry`, `StopsManifest`, `node:fs/promises`, `node:crypto`.
- Produces:
  - `interface BuiltStopFile { file: StopFile; bytes: string; version: string; sha256: string }`
  - `buildStopFile(operator: Operator, stops: Stop[]): BuiltStopFile`
  - `readManifest(outDir: string): Promise<StopsManifest | null>`
  - `writeSnapshot(outDir: string, updates: Partial<Record<Operator, Stop[]>>, now?: Date): Promise<StopsManifest>`

- [ ] **Step 1: Write failing snapshot tests**

Use temp directories. Assertions:
- `buildStopFile("kmb", stops)` serializes `{ schemaVersion: 1, operator: "kmb", stops }` as compact JSON (`JSON.stringify`), `sha256` is 64 hex chars matching actual sha256 of `bytes`, `version` is first 16 chars of `sha256`; building same stops twice gives identical version/bytes; changing a stop name changes version.
- `writeSnapshot(out, { kmb: stops }, new Date("2026-12-17T00:00:00Z"))` writes `v/<version>/kmb.json` whose contents equal `bytes`, and `manifest.json` with `schemaVersion: 1`, `updatedAt` matching now, `operators.kmb` matching `{ version, url: "v/<version>/kmb.json", count, sha256 }`.
- Calling `writeSnapshot` again with same kmb stops and a later date leaves `updatedAt` unchanged (from first call) and same entry.
- Updating only `ctb` with a later date keeps kmb entry untouched, adds ctb entry, updates `updatedAt`.
- `readManifest` missing dir/file returns `null`.
- After successful write, no `.tmp` files remain in `outDir`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/snapshot.test.ts`
Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement `src/crawler/snapshot.ts`**

- `buildStopFile`: `bytes = JSON.stringify({ schemaVersion: 1, operator, stops })`; sha256 hex; version = `sha256.slice(0, 16)`.
- `readManifest`: return `null` for `ENOENT`; otherwise parse JSON and validate `schemaVersion === 1` and `operators` object (throw on malformed existing manifest to avoid corrupting it).
- `writeSnapshot`:
  1. Read previous manifest or initialize `{ schemaVersion: 1, updatedAt: "", operators: {} }`.
  2. Determine processing order of `updates` keys; for each operator with `stops.length > 0` (empty updates ignored), build file, `mkdir(v/${version}, { recursive: true })`, write file if missing (write temp + rename), compute entry.
  3. Compare each new entry JSON string to previous entry; track `changed`.
  4. If first manifest (`updatedAt === ""`) or `changed`, set `updatedAt = (now ?? new Date()).toISOString()`.
  5. Write manifest temp file `${outDir}/manifest.json.tmp` then rename to `manifest.json`; return manifest.

- [ ] **Step 4: Run tests and typecheck**

Run: `npm test -- tests/crawler/snapshot.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/crawler/snapshot.ts tests/crawler/snapshot.test.ts
git commit -m "write versioned stop snapshots and atomic manifest"
```

---

### Task 10: Crawler orchestrator and CLI

**Files:**
- Create: `src/crawler/crawler.ts`
- Create: `src/crawler/cli.ts`
- Test: `tests/crawler/crawler.test.ts`
- Test: `tests/crawler/cli.test.ts`

**Interfaces:**
- Consumes: all adapters, `HttpClient`, `createHttpClient`, `StopDetailCache`, `normalizeStops`, `writeSnapshot`, `readManifest`, types.
- Produces:
  - `interface CrawlOptions { outDir: string; cachePath: string; operators?: Operator[]; concurrency?: number; operatorConcurrency?: number; adapters?: Partial<Record<Operator, StopSourceAdapter>>; createHttpClient?: () => HttpClient; now?: () => Date }`
  - `type OperatorOutcome = { operator: Operator; ok: true; count: number; version: string } | { operator: Operator; ok: false; error: string }`
  - `interface CrawlSummary { manifest: StopsManifest; outcomes: OperatorOutcome[] }`
  - `crawlAndPublish(options: CrawlOptions): Promise<CrawlSummary>`
  - `parseArgs(argv: string[]): { outDir: string; cachePath: string; operators: Operator[]; concurrency: number; operatorConcurrency: number; help: boolean }`

- [ ] **Step 1: Write failing orchestrator tests**

`tests/crawler/crawler.test.ts` uses temp dirs, fake adapters, and a seed manifest written by `writeSnapshot`:
- all operators succeed → outcomes all `ok: true`, manifest contains entries/files for each; cache file exists after run.
- operators run in parallel: two fake adapters each wait on a shared barrier that only resolves once both have started; with default options both complete (a sequential orchestrator would deadlock/time out). Outcomes remain in requested operator order.
- `operatorConcurrency: 1` runs adapters one at a time (track start/finish order).
- one adapter throws while another succeeds → successful operator updated; failed operator's previous manifest entry/version preserved; outcome for failed is `{ ok: false, error: <message> }`; previously unchanged operator entry untouched; parallel sibling still publishes.
- adapter returns `[]` → treated as failure (`ok: false`), existing entry preserved.
- cache is saved once after all operator workers settle even if one fails (e.g. spy/check `.tmp` cleanup and file contains details set by both CTB/GMB-style fake adapters).
- `operators: ["kmb"]` only runs kmb adapter.

`tests/crawler/cli.test.ts` asserts:
- `parseArgs([])` → `{ outDir: "public/stops", cachePath: ".cache/stops-details.json", operators: ["kmb","ctb","nlb","gmb"], concurrency: 4, operatorConcurrency: 4, help: false }`.
- `parseArgs(["--out","dist/stops","--operators","nlb,kmb","--concurrency","6","--operator-concurrency","2"])` overrides values (operator order `["nlb","kmb"]` as provided).
- invalid operator throws error containing `Unknown operator`.
- `parseArgs(["--help"])` sets `help: true`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/crawler/crawler.test.ts tests/crawler/cli.test.ts`
Expected: FAIL because modules do not exist.

- [ ] **Step 3: Implement `src/crawler/crawler.ts`**

- Default adapter map: `{ kmb: kmbAdapter, ctb: ctbAdapter, nlb: nlbAdapter, gmb: gmbAdapter }`. Default operators: `["kmb","nlb","ctb","gmb"]`; default per-adapter request `concurrency: 4`; default `operatorConcurrency: 4`.
- Create `StopDetailCache(cachePath)`, `await cache.load()`, `http = (options.createHttpClient ?? createHttpClient)()`.
- Run requested operators **in parallel** with `mapWithConcurrency(requestedOperators, operatorConcurrency, async (operator) => { ... })`. Each worker catches its own errors and returns `{ outcome, stops? }` so one failure never rejects the batch; `mapWithConcurrency` preserves outcome order matching the requested operator list.
  - Worker: if no adapter, return `{ outcome: { operator, ok: false, error: ... } }`; call `adapter.fetchStops({ getJson: (url) => http.getJson(url), cache, concurrency })`; `normalizeStops(operator, raw)`; if `stops.length === 0` throw `Error("No stops returned")`; compute `built = buildStopFile(operator, stops)` for the outcome `version`; return `{ outcome: { operator, ok: true, count: stops.length, version: built.version }, stops }`.
  - The shared `StopDetailCache` is safe to read/write from parallel workers because keys are namespaced by operator and Node is single-threaded; **do not** call `cache.save()` inside workers (concurrent saves would race on the same `.tmp` path). Wrap the parallel run in `try { ... } finally { await cache.save(); }` so the cache is saved exactly once after all workers settle.
  - Note: total in-flight requests can reach `operatorConcurrency × concurrency` (default 16), spread across three hostnames (Citybus and NLB share `rt.data.gov.hk`); users can pass `--operator-concurrency 1` to serialize operators or lower `--concurrency` if rate-limited.
- After all workers settle, build `updates` from successful results and call `manifest = await writeSnapshot(outDir, updates, now?.())`; return `{ manifest, outcomes }` in requested order.

- [ ] **Step 4: Implement `src/crawler/cli.ts`**

- Parse `--out`, `--cache`, `--operators` (comma-separated), `--concurrency` (positive integer), `--operator-concurrency` (positive integer, default 4), `--help`; throw on unknown flags/operators.
- `main()`: if help print usage lines and exit 0; else run `crawlAndPublish`, print one line per outcome (`kmb ok 7012 stops` or `ctb failed: ...`), print `manifest updatedAt`, exit 1 if any `ok: false`, else 0. Only invoke `main()` when executed directly (`import.meta.url` check) so tests can import `parseArgs`.

- [ ] **Step 5: Run tests, typecheck, and help smoke test**

Run: `npm test -- tests/crawler/crawler.test.ts tests/crawler/cli.test.ts && npm run typecheck && npm run crawl -- --help`
Expected: tests PASS, typecheck PASS, help prints usage and exits 0.

- [ ] **Step 6: Commit**

```bash
git add src/crawler/crawler.ts src/crawler/cli.ts tests/crawler/crawler.test.ts tests/crawler/cli.test.ts
git commit -m "add crawler orchestrator and CLI"
```

---

### Task 11: Scheduled GitHub Actions update job

**Files:**
- Create: `.github/workflows/update-stops.yml`

**Interfaces:**
- Consumes: `npm test`, `npm run crawl -- --out public/stops --cache .cache/stops-details.json`.
- Produces: scheduled workflow committing updated `public/stops` snapshot when data changes.

- [ ] **Step 1: Add workflow**

`.github/workflows/update-stops.yml`:
- Trigger: `schedule` cron `"17 18 * * *"` (02:17 Hong Kong) and `workflow_dispatch`.
- `permissions: contents: write`; `concurrency: { group: update-stops, cancel-in-progress: false }`.
- Job on `ubuntu-latest`: checkout, `actions/setup-node@v4` with node 20 and npm cache, `actions/cache@v4` restoring `.cache/stops-details.json` with key `stop-details-v1-${{ github.run_id }}` and restore-keys `stop-details-v1-`, `npm ci`, `npm test`, `npm run crawl -- --out public/stops --cache .cache/stops-details.json`.
- Commit step: configure bot user (`github-actions[bot]`), `git add public/stops`, if `git diff --cached --quiet` skip commit, else commit `chore: update bus stop snapshot` and `git push`.

- [ ] **Step 2: Verify workflow structure**

Run:
```bash
grep -q 'cron: "17 18 \* \* \*"' .github/workflows/update-stops.yml && \
grep -q 'npm run crawl -- --out public/stops' .github/workflows/update-stops.yml && \
grep -q 'git diff --cached --quiet' .github/workflows/update-stops.yml && echo "workflow ok"
```
Expected: prints `workflow ok`.

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/update-stops.yml
git commit -m "schedule stop snapshot crawler"
```

Note: this assumes the static host deploys from the repository (or auto-builds on push). If the chosen host uses direct upload/CLI deploy, replace the commit/push step with that host's deploy command; the crawler CLI output path stays the same.

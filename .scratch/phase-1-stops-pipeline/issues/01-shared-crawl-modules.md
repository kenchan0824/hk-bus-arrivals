# 01: Shared crawl modules

**What to build:** A shared foundation consumed by all four Operator crawl processes: the unified Stop schema and validation, precision-7 geohash derivation from a Stop's coordinates, deterministic normalization and JSON serialization, an HTTP helper with retries/backoff, timeouts and a browser-like User-Agent, and a configurable bounded worker pool for parallel per-route/per-stop fetching.

Only schema, validation, HTTP helpers and the worker pool are shared. Operator source logic and outputs stay separate. This is a prefactor with no Operator crawl included; it is complete when the shared modules are verified at the unit seam offline.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] Unified Stop schema validates a complete Stop and rejects missing/invalid fields (including `operator`, `stop_id`, names, coordinates and `geohash`).
- [ ] Missing language name fields fall back to an available language.
- [ ] Precision-7 `geohash` is derived from `(lon, lat)` and matches expected values for Hong Kong coordinates.
- [ ] Normalization sorts Stops by `operator` then `stop_id` with fixed key order and JSON formatting, so identical Stops produce identical bytes.
- [ ] HTTP helper retries with backoff, enforces timeouts, sends a browser-like User-Agent and reports exhaustion cleanly, tested with injected network.
- [ ] Bounded worker pool never exceeds the configured thread count, configurable per run, and returns deterministic results.
- [ ] Unit tests run offline with no live operator API calls.
- [ ] No Operator-specific source logic or Stop files are included.

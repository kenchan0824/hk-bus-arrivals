# 06: Orchestration, meta flow, and failure isolation

**What to build:** The Phase 1 pipeline orchestration. It runs the four independent Operator Stop processes and publishes their per-operator Stop files with `stops-meta.json`, including production deployment seeding and the hash-gated, locked meta update flow.

Before the four processes start, the build seeds its working directory by fetching the current production deployment's published Stop files and `stops-meta.json` over HTTP when a production deployment exists. Generated Stop files and meta are never committed. On a first-ever build with no previous files, any Operator failure fails the build rather than publishing an incomplete set.

Per-process meta flow:

1. Write the candidate Stop document, including each Stop's `geohash`, to a temporary stops file; compute its SHA-1 and `stops_count`.
2. Acquire the meta lock and read current meta, initialising an empty meta if none exists.
3. Compare the candidate SHA-1 with that Operator's existing `sha1`:
   - Matched: discard the temporary file and stop; `updated_at` stays unchanged.
   - Unmatched: atomically rename the temporary file into place.
4. For unmatched only: replace only that Operator's meta entry (`updated_at` = now, `stops_count`, `sha1`) and atomically overwrite meta via temp file then rename.
5. Unlock meta in every case — matched, unmatched, or failure.

The lock serialises concurrent Operator updates without lost updates. If a process fails before the rename, discard its temporary file; its previous Stop file and meta entry (`updated_at`, `stops_count`, `sha1`) remain untouched while other Operators refresh. The build-time pipeline command logs verbose per-Operator progress (start, Stop count, hash status, elapsed time), failure warnings via callbacks, and a final batch summary. Tests run at the build-time crawler seam with injected network and recorded fixtures; no live API calls.

**Blocked by:** 02 KMB Stop crawl, 03 Citybus Stop crawl, 04 NLB Stop crawl, 05 GMB Stop crawl

**Status:** done

- [x] One pipeline command runs the four independent Operator processes and writes `stops-KMB.json`, `stops-CTB.json`, `stops-NLB.json`, `stops-GMB.json` and `stops-meta.json`.
- [x] Build seeding fetches the current production deployment's published Stop files and meta when one exists, and tolerates no production deployment on the first-ever build.
- [x] Matched candidate hash discards the temporary file, leaves `updated_at` unchanged, does not write meta, and unlocks meta.
- [x] Unmatched candidate hash atomically renames the Stop file into place, replaces only that Operator's meta entry, atomically overwrites meta, and unlocks meta.
- [x] Parallel updates to different Operator meta entries do not lose updates.
- [x] A failed Operator process leaves its previous Stop file and meta entry untouched while other Operators refresh; temporary files are cleaned up and the lock is released in matched, unmatched and failure branches.
- [x] On a first-ever build with no previous files, any Operator failure fails the build.
- [x] SHA-1 in meta matches the exact per-Operator file bytes and `stops_count` matches that file's Stops array length.
- [x] The pipeline command reports verbose per-Operator progress (start, Stop count, hash status, elapsed time), failure warnings, and a final batch summary.

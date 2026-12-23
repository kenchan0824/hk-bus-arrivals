# Static PWA with a build-time stop index

HK Bus Arrivals is a static Vite + React PWA hosted on Vercel with no runtime backend. A crawler runs inside the Vercel production build — triggered daily at 05:30 HKT by a GitHub Actions cron calling a Vercel Deploy Hook — and emits the **Stop index** for KMB, Citybus, NLB and GMB as static JSON; the generated index is never committed to git. The browser caches the Stop index locally, does the 10–100m nearest-stop lookup itself, and calls the operators' ETA endpoints directly, since all four APIs are keyless and CORS-open.

## Considered Options

- **Thin backend or edge cache** for a shared Stop index, caching ETAs and centralising rate limiting. Rejected: it adds a server to run when there is no secret to hide and only the heavy Citybus crawl (~2k requests) actually benefits from being done once; that fits in a build step. Per-user ETA traffic is small.
- **Committing the generated Stop index daily** for Vercel to serve. Rejected: daily generated data bloats git history with no functional gain.

## Consequences

- The Stop index is stale between daily rebuilds; the app checks its last-update date and refreshes, and settings has a manual "update database" action.
- A failed crawl leaves the previous Vercel deployment live.
- The daily schedule depends on GitHub Actions (private repo, well within free minutes) and Vercel Hobby on a personal account (Deploy Hooks allowed).

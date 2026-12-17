// Crawler orchestrator: runs the requested operator adapters in parallel
// (bounded by operatorConcurrency, each adapter bounded by per-request
// concurrency), normalizes results, and publishes changed snapshots via
// writeSnapshot. Each worker catches its own errors so one failing operator
// never rejects the batch; failed operators keep their previous manifest
// entry. Every crawl fetches all stop data fresh (no persistent cache).

import type { HttpClient } from "./http";
import { createHttpClient, mapWithConcurrency } from "./http";
import { normalizeStops } from "./normalize";
import { buildStopFile, readManifest, writeSnapshot } from "./snapshot";
import { kmbAdapter } from "./adapters/kmb";
import { ctbAdapter } from "./adapters/ctb";
import { nlbAdapter } from "./adapters/nlb";
import { gmbAdapter } from "./adapters/gmb";
import type { StopSourceAdapter } from "./adapters/types";
import type { Operator, Stop, StopsManifest } from "../shared/types";

export interface CrawlOptions {
  outDir: string;
  operators?: Operator[];
  concurrency?: number;
  operatorConcurrency?: number;
  adapters?: Partial<Record<Operator, StopSourceAdapter>>;
  createHttpClient?: () => HttpClient;
  now?: () => Date;
}

export type OperatorOutcome =
  | { operator: Operator; ok: true; count: number; sha256: string }
  | { operator: Operator; ok: false; error: string };

export interface CrawlSummary {
  manifest: StopsManifest;
  outcomes: OperatorOutcome[];
}

const DEFAULT_OPERATORS: Operator[] = ["kmb", "ctb", "nlb", "gmb"];
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_OPERATOR_CONCURRENCY = 4;
const MAX_STOP_COUNT_DROP = 10;

const DEFAULT_ADAPTERS: Record<Operator, StopSourceAdapter> = {
  kmb: kmbAdapter,
  ctb: ctbAdapter,
  nlb: nlbAdapter,
  gmb: gmbAdapter,
};

interface WorkerResult {
  outcome: OperatorOutcome;
  stops?: Stop[];
}

export async function crawlAndPublish(options: CrawlOptions): Promise<CrawlSummary> {
  const requestedOperators = [...(options.operators ?? DEFAULT_OPERATORS)];
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const operatorConcurrency = options.operatorConcurrency ?? DEFAULT_OPERATOR_CONCURRENCY;
  const adapters: Partial<Record<Operator, StopSourceAdapter>> = {
    ...DEFAULT_ADAPTERS,
    ...options.adapters,
  };

  const http = (options.createHttpClient ?? (() => createHttpClient()))();
  const previous = await readManifest(options.outDir);

  const results = await mapWithConcurrency(
    requestedOperators,
    operatorConcurrency,
    async (operator): Promise<WorkerResult> => {
      const adapter = adapters[operator];
      if (!adapter) {
        return {
          outcome: {
            operator,
            ok: false,
            error: `No adapter registered for operator ${operator}`,
          },
        };
      }

      try {
        const raw = await adapter.fetchStops({
          getJson: <T>(url: string) => http.getJson<T>(url),
          concurrency,
        });
        const { stops } = normalizeStops(operator, raw);
        if (stops.length === 0) {
          throw new Error("No stops returned");
        }
        const previousCount = previous?.[operator]?.count;
        if (previousCount !== undefined && previousCount - stops.length > MAX_STOP_COUNT_DROP) {
          throw new Error(`Stop count dropped from ${previousCount} to ${stops.length}`);
        }
        const built = buildStopFile(operator, stops);
        return {
          outcome: {
            operator,
            ok: true,
            count: stops.length,
            sha256: built.sha256,
          },
          stops,
        };
      } catch (error) {
        return {
          outcome: {
            operator,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          },
        };
      }
    },
  );

  const updates: Partial<Record<Operator, Stop[]>> = {};
  for (const result of results) {
    if (result.outcome.ok && result.stops) {
      updates[result.outcome.operator] = result.stops;
    }
  }

  const manifest = await writeSnapshot(options.outDir, updates, options.now?.());
  return {
    manifest,
    outcomes: results.map((result) => result.outcome),
  };
}

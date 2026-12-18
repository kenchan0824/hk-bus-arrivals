// Crawler orchestrator: runs all operator adapters in parallel (each
// bounded by its per-operator request concurrency), normalizes results,
// validates stop counts, and publishes each changed operator's snapshot and
// manifest as soon as that operator's stops are fetched (writes are
// serialized to avoid manifest races). Operators whose content hash matches
// the previous manifest are left untouched. Each worker catches its own
// errors so one failing operator never rejects the batch; failed operators
// keep their previous manifest entry. Every crawl fetches all stop data
// fresh (no persistent cache).

import type { HttpClient } from "./http";
import { createHttpClient } from "./http";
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

const OPERATORS: Operator[] = ["kmb", "ctb", "nlb", "gmb"];
const REQUEST_CONCURRENCY: Record<Operator, number> = {
  kmb: 4,
  ctb: 4,
  nlb: 16,
  gmb: 16,
};
const MAX_STOP_COUNT_DROP = 10;

const DEFAULT_ADAPTERS: Record<Operator, StopSourceAdapter> = {
  kmb: kmbAdapter,
  ctb: ctbAdapter,
  nlb: nlbAdapter,
  gmb: gmbAdapter,
};

export async function crawlAndPublish(options: CrawlOptions): Promise<CrawlSummary> {
  const adapters: Partial<Record<Operator, StopSourceAdapter>> = {
    ...DEFAULT_ADAPTERS,
    ...options.adapters,
  };

  const http = (options.createHttpClient ?? (() => createHttpClient()))();
  const previous = await readManifest(options.outDir);
  let manifest: StopsManifest = previous ?? {};
  let publishTail: Promise<void> = Promise.resolve();

  const publish = (operator: Operator, stops: Stop[]): Promise<void> => {
    const task = publishTail.then(async () => {
      manifest = await writeSnapshot(options.outDir, { [operator]: stops }, options.now?.());
    });
    publishTail = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  };

  const outcomes = await Promise.all(
    OPERATORS.map(async (operator): Promise<OperatorOutcome> => {
      const adapter = adapters[operator];
      if (!adapter) {
        return {
          operator,
          ok: false,
          error: `No adapter registered for operator ${operator}`,
        };
      }

      try {
        const raw = await adapter.fetchStops({
          getJson: <T>(url: string) => http.getJson<T>(url),
          concurrency: REQUEST_CONCURRENCY[operator],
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
        if (previous?.[operator]?.sha256 !== built.sha256) {
          await publish(operator, stops);
        }
        return {
          operator,
          ok: true,
          count: stops.length,
          sha256: built.sha256,
        };
      } catch (error) {
        return {
          operator,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }),
  );

  return { manifest, outcomes };
}

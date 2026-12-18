// Crawls every operator in parallel, each bounded by its own request
// concurrency. Normalized stops are validated (non-empty, count-drop limit)
// and published immediately when their content hash differs from the previous
// manifest. Publish writes are synchronous inside snapshot, so concurrent
// completions cannot race on the manifest. Per-operator failures are isolated
// and leave the previous manifest entry intact. Nothing is cached between
// crawls.

import { createHttpClient, type HttpClient } from "./http";
import { normalizeStops } from "./normalize";
import { buildStopFile, readManifest, writeSnapshot } from "./snapshot";
import { kmbAdapter } from "./adapters/kmb";
import { ctbAdapter } from "./adapters/ctb";
import { nlbAdapter } from "./adapters/nlb";
import { gmbAdapter } from "./adapters/gmb";
import type { StopSourceAdapter } from "./adapters/types";
import type { Operator, StopsManifest } from "../shared/types";

export interface CrawlOptions {
  outDir: string;
  adapters?: Partial<Record<Operator, StopSourceAdapter>>;
  createHttpClient?: () => HttpClient;
}

export type OperatorOutcome =
  | { operator: Operator; ok: true; count: number; sha256: string }
  | { operator: Operator; ok: false; error: string };

export interface CrawlSummary {
  manifest: StopsManifest;
  outcomes: OperatorOutcome[];
}

interface CrawlContext {
  outDir: string;
  adapters: Partial<Record<Operator, StopSourceAdapter>>;
  http: Record<Operator, HttpClient>;
  previous: StopsManifest | null;
  manifest: StopsManifest;
}

const OPERATORS: Operator[] = ["gmb", "ctb", "nlb", "kmb"];
const REQUEST_CONCURRENCY: Record<Operator, number> = {
  gmb: 4,
  ctb: 8,
  nlb: 4,
  kmb: 1,
};
const GMB_MIN_REQUEST_INTERVAL_MS = 100;
const GMB_MAX_RETRIES = 5;
const MAX_STOP_COUNT_DROP = 10;

const DEFAULT_ADAPTERS: Record<Operator, StopSourceAdapter> = {
  kmb: kmbAdapter,
  ctb: ctbAdapter,
  nlb: nlbAdapter,
  gmb: gmbAdapter,
};

export async function crawlAndPublish(options: CrawlOptions): Promise<CrawlSummary> {
  const previous = await readManifest(options.outDir);
  const sharedHttp = (options.createHttpClient ?? createHttpClient)();
  const gmbHttp = options.createHttpClient
    ? sharedHttp
    : createHttpClient({
        minIntervalMs: GMB_MIN_REQUEST_INTERVAL_MS,
        maxRetries: GMB_MAX_RETRIES,
      });
  const context: CrawlContext = {
    outDir: options.outDir,
    adapters: { ...DEFAULT_ADAPTERS, ...options.adapters },
    http: { kmb: sharedHttp, ctb: sharedHttp, nlb: sharedHttp, gmb: gmbHttp },
    previous,
    manifest: previous ?? {},
  };

  const pending: Promise<OperatorOutcome>[] = [];
  for (const operator of OPERATORS) {
    pending.push(crawlOperator(context, operator));
  }
  const outcomes = await Promise.all(pending);
  return { manifest: context.manifest, outcomes };
}

async function crawlOperator(
  context: CrawlContext,
  operator: Operator,
): Promise<OperatorOutcome> {
  const startedAt = Date.now();
  console.log(`${operator} started (${REQUEST_CONCURRENCY[operator]} threads)...`);
  let count = 0;
  let updated = false;

  try {
    const adapter = context.adapters[operator];
    if (!adapter) {
      throw new Error(`No adapter registered for operator ${operator}`);
    }
    const raw = await adapter.fetchStops({
      getJson: context.http[operator].getJson,
      concurrency: REQUEST_CONCURRENCY[operator],
    });
    const { stops } = normalizeStops(operator, raw);
    count = stops.length;
    if (stops.length === 0) {
      throw new Error("No stops returned");
    }
    const previousEntry = context.previous?.[operator];
    if (previousEntry && previousEntry.count - stops.length > MAX_STOP_COUNT_DROP) {
      throw new Error(`Stop count dropped from ${previousEntry.count} to ${stops.length}`);
    }
    const built = buildStopFile(operator, stops);
    if (previousEntry?.sha256 !== built.sha256) {
      context.manifest = await writeSnapshot(context.outDir, operator, built);
      updated = true;
    }
    console.log(
      `${operator} ok: ${count} stops, ${updated ? "updated" : "unchanged"} in ${elapsedSeconds(startedAt)}s`,
    );
    return { operator, ok: true, count, sha256: built.sha256 };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`${operator} failed: ${message} (${count} stops in ${elapsedSeconds(startedAt)}s)`);
    return {
      operator,
      ok: false,
      error: message,
    };
  }
}

function elapsedSeconds(startedAt: number): string {
  return ((Date.now() - startedAt) / 1000).toFixed(1);
}

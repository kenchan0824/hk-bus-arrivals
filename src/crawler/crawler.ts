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
  http: HttpClient;
  previous: StopsManifest | null;
  manifest: StopsManifest;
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
  const previous = await readManifest(options.outDir);
  const context: CrawlContext = {
    outDir: options.outDir,
    adapters: { ...DEFAULT_ADAPTERS, ...options.adapters },
    http: (options.createHttpClient ?? createHttpClient)(),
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
  const adapter = context.adapters[operator];
  if (!adapter) {
    return { operator, ok: false, error: `No adapter registered for operator ${operator}` };
  }

  try {
    const raw = await adapter.fetchStops({
      getJson: context.http.getJson,
      concurrency: REQUEST_CONCURRENCY[operator],
    });
    const { stops } = normalizeStops(operator, raw);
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
    }
    return { operator, ok: true, count: stops.length, sha256: built.sha256 };
  } catch (error) {
    return {
      operator,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { crawlCtbStops } from '../operators/ctb';
import { crawlGmbStops } from '../operators/gmb';
import { crawlKmbStops } from '../operators/kmb';
import { crawlNlbStops } from '../operators/nlb';
import {
  OPERATORS,
  isErrorCode,
  sha1Hex,
  summarizeStopsDocument,
  type CandidateSummary,
  type FetchLike,
  type HttpClientOptions,
  type Operator,
} from '../shared';
import {
  backupPathFor,
  resolveFileSystem,
  temporaryPathFor,
  type PipelineFileSystem,
} from './fs';
import { withMetaLock, type MetaLockOptions } from './lock';
import {
  STOPS_META_FILENAME,
  readStopsMeta,
  serializeStopsMeta,
  stopsFilename,
  withOperatorMetaEntry,
  type StopsMeta,
} from './meta';
import { seedFromProduction } from './seed';

export interface OperatorCrawlOptions {
  httpOptions?: HttpClientOptions;
  concurrency?: number;
}

/** Crawls one Operator and returns the serialized `stops-{Operator}.json` text. */
export type OperatorCrawler = (options: OperatorCrawlOptions) => Promise<string>;

export const DEFAULT_CRAWLERS: Record<Operator, OperatorCrawler> = {
  KMB: crawlKmbStops,
  CTB: crawlCtbStops,
  NLB: crawlNlbStops,
  GMB: crawlGmbStops,
};

export type OperatorPublishStatus = 'updated' | 'unchanged';

/** Runtime configuration shared by the seeding and publish steps. */
export interface PipelineContext {
  outputDir: string;
  httpOptions?: HttpClientOptions;
  now?: () => Date;
  lockOptions?: MetaLockOptions;
  /** Injectable filesystem seam for the locked publish flow. */
  fs?: Partial<PipelineFileSystem>;
}

function publishedPaths(outputDir: string): {
  meta: string;
  stops: Record<Operator, string>;
} {
  const stops = {} as Record<Operator, string>;
  for (const operator of OPERATORS) {
    stops[operator] = join(outputDir, stopsFilename(operator));
  }
  return { meta: join(outputDir, STOPS_META_FILENAME), stops };
}

export interface PublishOperatorOptions extends PipelineContext {
  operator: Operator;
  crawl: OperatorCrawler;
  concurrency?: number;
}

export interface PublishOperatorResult {
  operator: Operator;
  status: OperatorPublishStatus;
  summary: CandidateSummary;
}

/**
 * Runs one Operator's crawl candidate through the hash-gated, locked meta
 * flow. Publishing a Stop file and its meta entry is all-or-nothing: on any
 * failure the candidate temp files are removed, the previous Stop file and
 * meta entry are restored untouched, and the meta lock is released.
 */
export async function publishOperatorStops(
  options: PublishOperatorOptions,
): Promise<PublishOperatorResult> {
  const { operator, outputDir } = options;
  const fs = resolveFileSystem(options.fs);
  const now = options.now ?? (() => new Date());
  const documentText = await options.crawl({
    httpOptions: options.httpOptions,
    concurrency: options.concurrency,
  });
  const summary = summarizeStopsDocument(operator, documentText);

  const paths = publishedPaths(outputDir);
  const stopPath = paths.stops[operator];
  const tempStopPath = temporaryPathFor(stopPath);
  const tempMetaPath = temporaryPathFor(paths.meta);
  const backupStopPath = backupPathFor(stopPath);

  try {
    await fs.writeFile(tempStopPath, documentText);
    return await withMetaLock(
      outputDir,
      async () => {
        const meta = await readStopsMeta(outputDir);
        const existing = meta.operators[operator];

        if (existing !== undefined && existing.sha1 === summary.sha1) {
          await fs.rm(tempStopPath, { force: true });
          return { operator, status: 'unchanged', summary };
        }

        const nextMeta = withOperatorMetaEntry(meta, operator, {
          updated_at: now().toISOString(),
          stops_count: summary.stops_count,
          sha1: summary.sha1,
        });

        await fs.writeFile(tempMetaPath, serializeStopsMeta(nextMeta));

        let backedUp = false;
        let stopPublished = false;
        try {
          // Copy the previous Stop file bytes aside so the live path can be
          // replaced atomically in one rename and restored if meta publish fails.
          try {
            await fs.copyFile(stopPath, backupStopPath);
            backedUp = true;
          } catch (error) {
            if (!isErrorCode(error, 'ENOENT')) throw error;
          }

          await fs.rename(tempStopPath, stopPath);
          stopPublished = true;
          await fs.rename(tempMetaPath, paths.meta);
        } catch (error) {
          let rollbackError: unknown;
          try {
            if (backedUp && stopPublished) {
              await fs.rename(backupStopPath, stopPath);
            } else if (!backedUp && stopPublished) {
              await fs.rm(stopPath, { force: true });
            }
          } catch (caught) {
            rollbackError = caught;
          }
          await fs.rm(tempMetaPath, { force: true });
          await fs.rm(tempStopPath, { force: true });
          await fs.rm(backupStopPath, { force: true });
          if (rollbackError !== undefined) {
            throw new AggregateError(
              [error, rollbackError],
              `Failed to roll back Operator ${operator} after publish failure`,
            );
          }
          throw error;
        }

        if (backedUp) {
          await fs.rm(backupStopPath, { force: true });
        }
        return { operator, status: 'updated', summary };
      },
      options.lockOptions,
    );
  } finally {
    await fs.rm(tempStopPath, { force: true });
    await fs.rm(tempMetaPath, { force: true });
    await fs.rm(backupStopPath, { force: true });
  }
}

export type OperatorRunResult =
  | (PublishOperatorResult & { elapsedMs: number })
  | { operator: Operator; status: 'failed'; error: unknown; elapsedMs: number };

export interface StopsPipelineOptions extends PipelineContext {
  /** Base URL of the current production deployment, when one exists. */
  productionBaseUrl?: string;
  /** Injected network implementation merged into `httpOptions.fetch`. */
  fetch?: FetchLike;
  concurrency?: number;
  /** Injectable crawlers, defaulting to the four recorded Operator crawlers. */
  crawlers?: Partial<Record<Operator, OperatorCrawler>>;
  /** Called when each Operator crawl starts. */
  onOperatorStart?: (operator: Operator) => void;
  /** Called when each Operator crawl completes, succeeds, or fails. */
  onOperatorComplete?: (result: OperatorRunResult) => void;
}

export interface StopsPipelineResult {
  firstRun: boolean;
  seeded: boolean;
  operators: Record<Operator, OperatorRunResult>;
}

async function hasCompletePreviousSet(outputDir: string): Promise<boolean> {
  let meta: StopsMeta;
  try {
    meta = await readStopsMeta(outputDir);
  } catch {
    return false;
  }

  const paths = publishedPaths(outputDir);
  for (const operator of OPERATORS) {
    const entry = meta.operators[operator];
    if (entry === undefined) return false;

    let bytes: Buffer;
    try {
      bytes = await readFile(paths.stops[operator]);
    } catch {
      return false;
    }

    let summary: CandidateSummary;
    try {
      summary = summarizeStopsDocument(operator, bytes.toString('utf8'));
    } catch {
      return false;
    }

    if (
      summary.stops_count !== entry.stops_count ||
      summary.sha1 !== entry.sha1 ||
      sha1Hex(bytes) !== entry.sha1
    ) {
      return false;
    }
  }
  return true;
}

async function cleanupPublishedOutput(outputDir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(outputDir);
  } catch (error) {
    if (isErrorCode(error, 'ENOENT')) return;
    throw error;
  }
  await Promise.all(
    names
      .filter((name) => name.startsWith('stops-'))
      .map((name) => rm(join(outputDir, name), { recursive: true, force: true })),
  );
}

/**
 * Runs the four independent Operator Stop processes. Before they start, the
 * working directory is seeded from the current production deployment when
 * one exists. A failure without a complete previous published set fails the
 * build; otherwise the failed Operator keeps its previous Stop file and meta
 * entry while the other Operators refresh.
 */
export async function runStopsPipeline(
  options: StopsPipelineOptions,
): Promise<StopsPipelineResult> {
  const outputDir = options.outputDir;
  await mkdir(outputDir, { recursive: true });

  const httpOptions: HttpClientOptions = {
    ...options.httpOptions,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
  };
  const context: PipelineContext = {
    outputDir,
    httpOptions,
    now: options.now,
    lockOptions: options.lockOptions,
    fs: options.fs,
  };

  const seeded = await seedFromProduction({
    outputDir,
    productionBaseUrl: options.productionBaseUrl,
    httpOptions,
  });

  const firstRun = !(await hasCompletePreviousSet(outputDir));

  const operators = {} as Record<Operator, OperatorRunResult>;
  const results = await Promise.all(
    OPERATORS.map(async (operator): Promise<OperatorRunResult> => {
      const crawl = options.crawlers?.[operator] ?? DEFAULT_CRAWLERS[operator];
      const startedAt = performance.now();
      options.onOperatorStart?.(operator);
      try {
        const result = await publishOperatorStops({
          ...context,
          operator,
          crawl,
          concurrency: options.concurrency,
        });
        const finished = { ...result, elapsedMs: performance.now() - startedAt };
        options.onOperatorComplete?.(finished);
        return finished;
      } catch (error) {
        const failed = {
          operator,
          status: 'failed' as const,
          error,
          elapsedMs: performance.now() - startedAt,
        };
        options.onOperatorComplete?.(failed);
        return failed;
      }
    }),
  );

  for (const result of results) {
    operators[result.operator] = result;
  }

  const failures = results.filter(
    (result): result is Extract<OperatorRunResult, { status: 'failed' }> =>
      result.status === 'failed',
  );
  if (firstRun && failures.length > 0) {
    const names = failures.map((failure) => failure.operator).join(', ');
    // Never leave an incomplete Stop set when there is no complete previous baseline.
    await cleanupPublishedOutput(outputDir);
    throw new AggregateError(
      failures.map((failure) => failure.error),
      `First-ever Stops build failed for Operator(s): ${names}`,
    );
  }

  return { firstRun, seeded, operators };
}

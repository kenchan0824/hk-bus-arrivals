import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { crawlCtbStops } from '../operators/ctb';
import { crawlGmbStops } from '../operators/gmb';
import { crawlKmbStops } from '../operators/kmb';
import { crawlNlbStops } from '../operators/nlb';
import {
  OPERATORS,
  type FetchLike,
  type HttpClientOptions,
  type Operator,
} from '../shared';
import { withMetaLock, type MetaLockOptions } from './lock';
import {
  STOPS_META_FILENAME,
  STOPS_META_SCHEMA_VERSION,
  backupPathFor,
  readStopsMeta,
  serializeStopsMeta,
  sha1Hex,
  stopsFilename,
  summarizeStopsDocument,
  temporaryPathFor,
  type CandidateSummary,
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

/** Injectable filesystem operations used by the locked publish flow. */
export interface PipelineFileSystem {
  writeFile(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, options?: { force?: boolean; recursive?: boolean }): Promise<void>;
}

const NODE_FS: PipelineFileSystem = {
  writeFile: async (path, data) => {
    await writeFile(path, data, 'utf8');
  },
  rename: async (from, to) => {
    await rename(from, to);
  },
  rm: async (path, options) => {
    await rm(path, options);
  },
};

function resolveFileSystem(overrides?: Partial<PipelineFileSystem>): PipelineFileSystem {
  return { ...NODE_FS, ...overrides };
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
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

export interface PublishOperatorOptions {
  operator: Operator;
  outputDir: string;
  crawl: OperatorCrawler;
  httpOptions?: HttpClientOptions;
  concurrency?: number;
  now?: () => Date;
  lockOptions?: MetaLockOptions;
  fs?: Partial<PipelineFileSystem>;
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

        const nextMeta: StopsMeta = {
          schema_version: STOPS_META_SCHEMA_VERSION,
          operators: {
            ...meta.operators,
            [operator]: {
              updated_at: now().toISOString(),
              stops_count: summary.stops_count,
              sha1: summary.sha1,
            },
          },
        };

        await fs.writeFile(tempMetaPath, serializeStopsMeta(nextMeta));

        let backedUp = false;
        let stopPublished = false;
        try {
          // Keep the previous Stop file bytes so a failed meta publish can
          // restore them atomically.
          try {
            await fs.rename(stopPath, backupStopPath);
            backedUp = true;
          } catch (error) {
            if (!isNotFound(error)) throw error;
          }

          await fs.rename(tempStopPath, stopPath);
          stopPublished = true;
          await fs.rename(tempMetaPath, paths.meta);
        } catch (error) {
          let rollbackError: unknown;
          try {
            if (backedUp) {
              await fs.rename(backupStopPath, stopPath);
            } else if (stopPublished) {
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
  | PublishOperatorResult
  | { operator: Operator; status: 'failed'; error: unknown };

export interface StopsPipelineOptions {
  outputDir: string;
  /** Base URL of the current production deployment, when one exists. */
  productionBaseUrl?: string;
  /** Injected network implementation used for seeding and default crawlers. */
  fetch?: FetchLike;
  httpOptions?: HttpClientOptions;
  concurrency?: number;
  /** Injectable crawlers, defaulting to the four recorded Operator crawlers. */
  crawlers?: Partial<Record<Operator, OperatorCrawler>>;
  now?: () => Date;
  lockOptions?: MetaLockOptions;
  /** Injectable filesystem seam for the locked publish flow. */
  fs?: Partial<PipelineFileSystem>;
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
    if (isNotFound(error)) return;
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

  const seeded = await seedFromProduction({
    outputDir,
    productionBaseUrl: options.productionBaseUrl,
    fetch: options.fetch,
    httpOptions: options.httpOptions,
  });

  const firstRun = !(await hasCompletePreviousSet(outputDir));

  const operators = {} as Record<Operator, OperatorRunResult>;
  const results = await Promise.all(
    OPERATORS.map(async (operator): Promise<OperatorRunResult> => {
      const crawl = options.crawlers?.[operator] ?? DEFAULT_CRAWLERS[operator];
      try {
        const result = await publishOperatorStops({
          operator,
          outputDir,
          crawl,
          httpOptions,
          concurrency: options.concurrency,
          now: options.now,
          lockOptions: options.lockOptions,
          fs: options.fs,
        });
        return result;
      } catch (error) {
        return { operator, status: 'failed', error };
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

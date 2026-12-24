import { randomUUID } from 'node:crypto';
import { access, mkdir, rename, rm, writeFile } from 'node:fs/promises';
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
  readStopsMeta,
  serializeStopsMeta,
  stopsFilename,
  summarizeStopsDocument,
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

export interface PublishOperatorOptions {
  operator: Operator;
  outputDir: string;
  crawl: OperatorCrawler;
  httpOptions?: HttpClientOptions;
  concurrency?: number;
  now?: () => Date;
  lockOptions?: MetaLockOptions;
}

export interface PublishOperatorResult {
  operator: Operator;
  status: OperatorPublishStatus;
  summary: CandidateSummary;
}

/**
 * Runs one Operator's crawl candidate through the hash-gated, locked meta
 * flow. On any failure before the Stop file rename, the candidate temp file
 * is removed, previous Stop file and meta entry stay untouched, and the meta
 * lock is released.
 */
export async function publishOperatorStops(
  options: PublishOperatorOptions,
): Promise<PublishOperatorResult> {
  const { operator, outputDir } = options;
  const now = options.now ?? (() => new Date());
  const documentText = await options.crawl({
    httpOptions: options.httpOptions,
    concurrency: options.concurrency,
  });
  const summary = summarizeStopsDocument(operator, documentText);

  const stopFilename = stopsFilename(operator);
  const stopPath = join(outputDir, stopFilename);
  const tempStopPath = join(outputDir, `${stopFilename}.tmp-${process.pid}-${randomUUID()}`);

  await writeFile(tempStopPath, documentText, 'utf8');
  try {
    return await withMetaLock(
      outputDir,
      async () => {
        const meta = await readStopsMeta(outputDir);
        const existing = meta.operators[operator];

        if (existing !== undefined && existing.sha1 === summary.sha1) {
          await rm(tempStopPath, { force: true });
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

        const metaPath = join(outputDir, STOPS_META_FILENAME);
        const tempMetaPath = join(outputDir, `${STOPS_META_FILENAME}.tmp-${process.pid}-${randomUUID()}`);

        try {
          await writeFile(tempMetaPath, serializeStopsMeta(nextMeta), 'utf8');
          await rename(tempStopPath, stopPath);
          await rename(tempMetaPath, metaPath);
        } catch (error) {
          await rm(tempMetaPath, { force: true });
          throw error;
        }

        return { operator, status: 'updated', summary };
      },
      options.lockOptions,
    );
  } finally {
    await rm(tempStopPath, { force: true });
  }
}

export type OperatorRunResult =
  | { operator: Operator; status: OperatorPublishStatus; summary: CandidateSummary }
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
}

export interface StopsPipelineResult {
  firstRun: boolean;
  seeded: boolean;
  operators: Record<Operator, OperatorRunResult>;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function hasPreviousFiles(outputDir: string): Promise<boolean> {
  const paths = [
    join(outputDir, STOPS_META_FILENAME),
    ...OPERATORS.map((operator) => join(outputDir, stopsFilename(operator))),
  ];
  const exists = await Promise.all(paths.map((path) => pathExists(path)));
  return exists.some(Boolean);
}

/**
 * Runs the four independent Operator Stop processes. Before they start, the
 * working directory is seeded from the current production deployment when
 * one exists. A failure with no previous files fails the build; otherwise the
 * failed Operator keeps its previous Stop file and meta entry while the other
 * Operators refresh.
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

  const firstRun = !(await hasPreviousFiles(outputDir));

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
    // Never leave an incomplete Stop set from a failed first-ever build.
    await Promise.all(
      [
        join(outputDir, STOPS_META_FILENAME),
        ...OPERATORS.map((operator) => join(outputDir, stopsFilename(operator))),
      ].map((path) => rm(path, { force: true })),
    );
    throw new AggregateError(
      failures.map((failure) => failure.error),
      `First-ever Stops build failed for Operator(s): ${names}`,
    );
  }

  return { firstRun, seeded, operators };
}

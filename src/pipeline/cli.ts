import { resolve } from 'node:path';
import { OPERATORS, errorMessage } from '../shared';
import {
  runStopsPipeline,
  type OperatorRunResult,
  type StopsPipelineOptions,
  type StopsPipelineResult,
} from './orchestrate';

const DEFAULT_CONCURRENCY = 4;

interface CliOptions {
  outputDir: string;
  productionBaseUrl?: string;
  concurrency?: number;
}

export interface CliRuntime {
  log?: (message: string) => void;
  warn?: (message: string) => void;
  runPipeline?: (options: StopsPipelineOptions) => Promise<StopsPipelineResult>;
}

const USAGE = `Usage: npm run pipeline -- [options]

Options:
  --output-dir <dir>             Directory for stops-*.json and stops-meta.json
                                 (default: STOPS_OUTPUT_DIR or current directory)
  --production-base-url <url>    Current production deployment URL to seed from
                                 (default: STOPS_PRODUCTION_BASE_URL or PRODUCTION_BASE_URL)
  --concurrency <n>              Worker pool concurrency per Operator
  --help                         Show this help`;

function parsePositiveInteger(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${flag} must be a positive integer, got ${value}`);
  }
  return parsed;
}

export function parseCliOptions(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): CliOptions | undefined {
  let outputDir = env.STOPS_OUTPUT_DIR ?? process.cwd();
  let productionBaseUrl = env.STOPS_PRODUCTION_BASE_URL ?? env.PRODUCTION_BASE_URL;
  let concurrency: number | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    if (argument === '--help' || argument === '-h') {
      return undefined;
    }
    if (argument === '--output-dir') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error('--output-dir requires a value');
      outputDir = value;
      index += 1;
    } else if (argument === '--production-base-url') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error('--production-base-url requires a value');
      productionBaseUrl = value;
      index += 1;
    } else if (argument === '--concurrency') {
      const value = argv[index + 1];
      if (value === undefined) throw new Error('--concurrency requires a value');
      concurrency = parsePositiveInteger(value, '--concurrency');
      index += 1;
    } else {
      throw new Error(`Unknown option: ${argument}`);
    }
  }

  return {
    outputDir: resolve(outputDir),
    productionBaseUrl,
    concurrency,
  };
}

function formatSeconds(milliseconds: number): string {
  return `${(milliseconds / 1000).toFixed(1)}s`;
}

export async function runStopsPipelineCli(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
  runtime: CliRuntime = {},
): Promise<void> {
  const options = parseCliOptions(argv, env);
  const log = runtime.log ?? ((message: string) => console.log(message));
  const warn = runtime.warn ?? ((message: string) => console.warn(message));
  const runPipeline = runtime.runPipeline ?? runStopsPipeline;

  if (options === undefined) {
    log(USAGE);
    return;
  }

  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  log('Stops pipeline starting...');
  log(`Output directory: ${options.outputDir}`);
  log(
    `Concurrency: ${concurrency}${options.concurrency === undefined ? ' (default)' : ''} per Operator`,
  );
  log(
    options.productionBaseUrl === undefined
      ? 'Production seeding: skipped (no production deployment URL)'
      : `Production seeding: ${options.productionBaseUrl}`,
  );

  const result = await runPipeline({
    ...options,
    onOperatorStart: (operator) => {
      log(`${operator}: crawling Stops...`);
    },
    onOperatorComplete: (operatorResult) => {
      const seconds = formatSeconds(operatorResult.elapsedMs);
      if (operatorResult.status === 'failed') {
        warn(`${operatorResult.operator}: failed after ${seconds}: ${errorMessage(operatorResult.error)}`);
        return;
      }
      const hashStatus = operatorResult.status === 'updated' ? 'hash changed' : 'hash unchanged';
      log(
        `${operatorResult.operator}: ${operatorResult.summary.stops_count} stops, ${hashStatus}, ${seconds}`,
      );
    },
  });

  const results = OPERATORS.map((operator) => result.operators[operator]);
  const failures = results.filter(
    (operatorResult): operatorResult is Extract<OperatorRunResult, { status: 'failed' }> =>
      operatorResult.status === 'failed',
  );
  const updated = results.filter((operatorResult) => operatorResult.status === 'updated').length;
  const unchanged = results.filter((operatorResult) => operatorResult.status === 'unchanged').length;
  const succeeded = results.length - failures.length;
  const failureDetail = failures.length > 0 ? `, ${failures.length} failed` : '';
  log(
    `Stops pipeline finished: ${succeeded}/${results.length} Operators succeeded (${updated} hash changed, ${unchanged} hash unchanged${failureDetail}; ${
      result.firstRun ? 'first-ever build' : 'incremental build'
    }, ${result.seeded ? 'seeded from production' : 'no production seed'}).`,
  );

  if (result.firstRun && failures.length > 0) {
    throw new AggregateError(
      failures.map((failure) => failure.error),
      `First-ever Stops build failed for Operator(s): ${failures
        .map((failure) => failure.operator)
        .join(', ')}`,
    );
  }

  if (failures.length === results.length) {
    throw new AggregateError(
      failures.map((failure) => failure.error),
      `All Operators failed: ${failures.map((failure) => failure.operator).join(', ')}`,
    );
  }
}

// This module is a CLI library; the executable entry point lives in cli-entry.ts.


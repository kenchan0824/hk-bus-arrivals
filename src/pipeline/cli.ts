import { resolve } from 'node:path';
import { OPERATORS } from '../shared';
import { runStopsPipeline } from './orchestrate';

interface CliOptions {
  outputDir: string;
  productionBaseUrl?: string;
  concurrency?: number;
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

export async function runStopsPipelineCli(
  argv: readonly string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  const options = parseCliOptions(argv, env);
  if (options === undefined) {
    console.log(USAGE);
    return;
  }

  const result = await runStopsPipeline(options);
  console.log(
    `Stops pipeline finished (${result.firstRun ? 'first-ever build' : 'incremental build'}, ${
      result.seeded ? 'seeded from production' : 'no production seed'
    }).`,
  );
  for (const operator of OPERATORS) {
    const operatorResult = result.operators[operator];
    if (operatorResult.status === 'failed') {
      console.warn(`  ${operator}: failed, kept previous Stop file and meta entry`);
    } else {
      console.log(`  ${operator}: ${operatorResult.status}`);
    }
  }
}

// This module is the pipeline command entry point (run via `npm run pipeline`).
runStopsPipelineCli().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

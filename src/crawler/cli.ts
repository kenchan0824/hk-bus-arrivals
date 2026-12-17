// CLI entry point (`npm run crawl`). Parses flags, runs crawlAndPublish,
// and prints one outcome line per operator plus the manifest update time.
// Exits 1 if any operator failed. parseArgs is exported for tests.

import { pathToFileURL } from "node:url";
import type { Operator } from "../shared/types";
import { crawlAndPublish } from "./crawler";

const ALL_OPERATORS: Operator[] = ["kmb", "ctb", "nlb", "gmb"];

export interface ParsedArgs {
  outDir: string;
  cachePath: string;
  operators: Operator[];
  concurrency: number;
  operatorConcurrency: number;
  help: boolean;
}

const USAGE = `Usage: npm run crawl -- [options]

Options:
  --out <dir>                  Output directory (default: public/stops)
  --cache <file>               Stop detail cache file (default: .cache/stops-details.json)
  --operators <list>           Comma-separated operators: kmb, ctb, nlb, gmb
  --concurrency <n>            Requests per operator adapter (default: 4)
  --operator-concurrency <n>   Operators crawled in parallel (default: 4)
  --help                       Show this help`;

function parsePositiveInt(flag: string, value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new Error(`${flag} must be a positive integer: ${value}`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${flag} must be a positive integer: ${value}`);
  }
  return parsed;
}

function parseOperators(value: string): Operator[] {
  return value.split(",").map((raw) => {
    const name = raw.trim();
    if (!ALL_OPERATORS.includes(name as Operator)) {
      throw new Error(`Unknown operator: ${name}`);
    }
    return name as Operator;
  });
}

export function parseArgs(argv: string[]): ParsedArgs {
  const args: ParsedArgs = {
    outDir: "public/stops",
    cachePath: ".cache/stops-details.json",
    operators: [...ALL_OPERATORS],
    concurrency: 4,
    operatorConcurrency: 4,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i];
    if (raw === "--help") {
      args.help = true;
      continue;
    }
    if (!raw.startsWith("--")) {
      throw new Error(`Unexpected argument: ${raw}`);
    }

    let flag = raw;
    let inlineValue: string | undefined;
    const equalsIndex = raw.indexOf("=");
    if (equalsIndex !== -1) {
      flag = raw.slice(0, equalsIndex);
      inlineValue = raw.slice(equalsIndex + 1);
    }

    const takeValue = (): string => {
      if (inlineValue !== undefined) {
        return inlineValue;
      }
      const next = argv[i + 1];
      if (next === undefined) {
        throw new Error(`Missing value for ${flag}`);
      }
      i += 1;
      return next;
    };

    switch (flag) {
      case "--out":
        args.outDir = takeValue();
        break;
      case "--cache":
        args.cachePath = takeValue();
        break;
      case "--operators":
        args.operators = parseOperators(takeValue());
        break;
      case "--concurrency":
        args.concurrency = parsePositiveInt(flag, takeValue());
        break;
      case "--operator-concurrency":
        args.operatorConcurrency = parsePositiveInt(flag, takeValue());
        break;
      default:
        throw new Error(`Unknown flag: ${flag}`);
    }
  }

  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(USAGE);
    process.exitCode = 0;
    return;
  }

  const summary = await crawlAndPublish({
    outDir: args.outDir,
    cachePath: args.cachePath,
    operators: args.operators,
    concurrency: args.concurrency,
    operatorConcurrency: args.operatorConcurrency,
  });

  for (const outcome of summary.outcomes) {
    if (outcome.ok) {
      console.log(`${outcome.operator} ok ${outcome.count} stops`);
    } else {
      console.log(`${outcome.operator} failed: ${outcome.error}`);
    }
  }
  console.log(`manifest updatedAt: ${summary.manifest.updatedAt}`);
  process.exitCode = summary.outcomes.some((outcome) => !outcome.ok) ? 1 : 0;
}

const isDirectRun =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

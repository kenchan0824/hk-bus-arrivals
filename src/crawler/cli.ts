// CLI entry point (`npm run crawl`). Parses flags, runs crawlAndPublish,
// and prints the latest per-operator manifest update time. Operator progress
// is logged by the crawler. Exits 1 if any operator failed. parseArgs is
// exported for tests.

import { pathToFileURL } from "node:url";
import { crawlAndPublish, OPERATORS } from "./crawler";
import type { Operator } from "../shared/types";

export interface ParsedArgs {
  outDir: string;
  operators?: Operator[];
  help: boolean;
}

const USAGE = `Usage: npm run crawl -- [options]

Options:
  --out <dir>        Output directory (default: public/stops)
  --ops <list> Comma-separated operators to crawl (${OPERATORS.join(", ")}; default: all)
  --help             Show this help`;

function parseOperators(value: string): Operator[] {
  if (value.trim() === "") {
    throw new Error("No operators specified");
  }
  const selected: Operator[] = [];
  for (const raw of value.split(",")) {
    const name = raw.trim();
    if (!OPERATORS.includes(name as Operator)) {
      throw new Error(`Unknown operator: ${name}`);
    }
    const operator = name as Operator;
    if (!selected.includes(operator)) {
      selected.push(operator);
    }
  }
  return selected;
}

export function parseArgs(argv: string[]): ParsedArgs {
  let outDir = "public/stops";
  let operators: Operator[] | undefined;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help") {
      help = true;
    } else if (arg === "--out") {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new Error("Missing value for --out");
      }
      outDir = value;
      i += 1;
    } else if (arg === "--ops") {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new Error("Missing value for --ops");
      }
      operators = parseOperators(value);
      i += 1;
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  return operators === undefined ? { outDir, help } : { outDir, operators, help };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    console.log(USAGE);
    process.exitCode = 1;
    return;
  }

  const args = parseArgs(argv);
  if (args.help) {
    console.log(USAGE);
    process.exitCode = 0;
    return;
  }

  const summary = await crawlAndPublish({ outDir: args.outDir, operators: args.operators });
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

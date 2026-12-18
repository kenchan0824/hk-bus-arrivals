// CLI entry point (`npm run crawl`). Parses flags, runs crawlAndPublish,
// and prints the latest per-operator manifest update time. Operator progress
// is logged by the crawler. Exits 1 if any operator failed. parseArgs is
// exported for tests.

import { pathToFileURL } from "node:url";
import { crawlAndPublish } from "./crawler";

export interface ParsedArgs {
  outDir: string;
  help: boolean;
}

const USAGE = `Usage: npm run crawl -- [options]

Options:
  --out <dir>   Output directory (default: public/stops)
  --help        Show this help`;

export function parseArgs(argv: string[]): ParsedArgs {
  let outDir = "public/stops";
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
    } else {
      throw new Error(`Unknown flag: ${arg}`);
    }
  }

  return { outDir, help };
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

  const summary = await crawlAndPublish({ outDir: args.outDir });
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

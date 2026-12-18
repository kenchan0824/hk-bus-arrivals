// CLI entry point (`npm run crawl`). Parses flags, runs crawlAndPublish,
// and prints one outcome line per operator plus the latest per-operator
// manifest update time. Exits 1 if any operator failed. parseArgs is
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
  const args: ParsedArgs = {
    outDir: "public/stops",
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

  const summary = await crawlAndPublish({ outDir: args.outDir });

  for (const outcome of summary.outcomes) {
    if (outcome.ok) {
      console.log(`${outcome.operator} ok ${outcome.count} stops`);
    } else {
      console.log(`${outcome.operator} failed: ${outcome.error}`);
    }
  }
  const updatedAt = Object.values(summary.manifest)
    .map((entry) => entry?.updatedAt)
    .filter((value): value is string => typeof value === "string")
    .sort()
    .at(-1);
  console.log(`manifest updatedAt: ${updatedAt ?? "none"}`);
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

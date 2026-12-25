import { describe, expect, it } from 'vitest';
import { parseCliOptions, runStopsPipelineCli } from '../src/pipeline/cli';
import type { OperatorRunResult } from '../src/pipeline/orchestrate';
import { OPERATORS, type Operator } from '../src/shared';

function updatedResult(
  operator: Operator,
  stopsCount: number,
  elapsedMs: number,
  status: 'updated' | 'unchanged' = 'updated',
): OperatorRunResult {
  return {
    operator,
    status,
    summary: { sha1: 'a'.repeat(40), stops_count: stopsCount },
    elapsedMs,
  };
}

function failedResult(operator: Operator, message: string, elapsedMs: number): OperatorRunResult {
  return { operator, status: 'failed', error: new Error(message), elapsedMs };
}

describe('pipeline CLI', () => {
  it('parses options without executing the pipeline on import', () => {
    expect(
      parseCliOptions(
        ['--output-dir', './out', '--production-base-url', 'https://prod.test', '--concurrency', '3'],
        {},
      ),
    ).toEqual({
      outputDir: expect.stringMatching(/\/out$/),
      productionBaseUrl: 'https://prod.test',
      concurrency: 3,
    });
  });

  it('returns undefined for --help and rejects invalid values', () => {
    expect(parseCliOptions(['--help'], {})).toBeUndefined();
    expect(() => parseCliOptions(['--concurrency', '0'], {})).toThrow(/positive integer/);
    expect(() => parseCliOptions(['--unknown'], {})).toThrow(/Unknown option/);
  });

  it('prints verbose progress with concurrency, start hints, counts, hash status and elapsed time', async () => {
    const logs: string[] = [];
    const warnings: string[] = [];
    const results = {
      KMB: updatedResult('KMB', 12, 1234),
      CTB: updatedResult('CTB', 7, 2001),
      NLB: updatedResult('NLB', 5, 500, 'unchanged'),
      GMB: updatedResult('GMB', 9, 3100),
    } as Record<Operator, OperatorRunResult>;

    await runStopsPipelineCli(
      ['--output-dir', './out', '--concurrency', '8', '--production-base-url', 'https://prod.test'],
      {},
      {
        log: (message) => logs.push(message),
        warn: (message) => warnings.push(message),
        runPipeline: async (options) => {
          for (const operator of OPERATORS) {
            options.onOperatorStart?.(operator);
            options.onOperatorComplete?.(results[operator]);
          }
          return { firstRun: false, seeded: true, operators: results };
        },
      },
    );

    expect(logs[0]).toBe('Stops pipeline starting...');
    expect(logs).toContain('Concurrency: 8 per Operator');
    expect(logs).toContain('Production seeding: https://prod.test');
    for (const operator of OPERATORS) {
      const startLine = logs.find((line) => line.startsWith(`${operator}: crawling`));
      expect(startLine).toBeDefined();
      expect(startLine?.endsWith('...')).toBe(true);
    }
    expect(logs).toContain('KMB: 12 stops, hash changed, 1.2s');
    expect(logs).toContain('NLB: 5 stops, hash unchanged, 0.5s');
    expect(logs.at(-1)).toContain(
      '4/4 Operators succeeded (3 hash changed, 1 hash unchanged; incremental build, seeded from production).',
    );
    expect(warnings).toEqual([]);
  });

  it('reports a failed Operator while completing an incremental batch with successful Operators', async () => {
    const logs: string[] = [];
    const warnings: string[] = [];
    const results = {
      KMB: updatedResult('KMB', 12, 120),
      CTB: failedResult('CTB', 'CTB upstream failure', 300),
      NLB: updatedResult('NLB', 5, 500, 'unchanged'),
      GMB: updatedResult('GMB', 9, 800),
    } as Record<Operator, OperatorRunResult>;

    await runStopsPipelineCli(['--output-dir', './out'], {}, {
      log: (message) => logs.push(message),
      warn: (message) => warnings.push(message),
      runPipeline: async (options) => {
        for (const operator of OPERATORS) {
          options.onOperatorStart?.(operator);
          options.onOperatorComplete?.(results[operator]);
        }
        return { firstRun: false, seeded: false, operators: results };
      },
    });

    expect(logs).toContain('Concurrency: 4 (default) per Operator');
    expect(logs).toContain('Production seeding: skipped (no production deployment URL)');
    expect(warnings).toContain('CTB: failed after 0.3s: CTB upstream failure');
    expect(logs.at(-1)).toContain(
      '3/4 Operators succeeded (2 hash changed, 1 hash unchanged, 1 failed; incremental build, no production seed).',
    );
  });

  it('fails the command when any Operator fails on a first-ever build', async () => {
    const logs: string[] = [];
    const warnings: string[] = [];
    const results = {
      KMB: updatedResult('KMB', 12, 120),
      CTB: failedResult('CTB', 'CTB upstream failure', 300),
      NLB: updatedResult('NLB', 5, 500, 'unchanged'),
      GMB: updatedResult('GMB', 9, 800),
    } as Record<Operator, OperatorRunResult>;

    await expect(
      runStopsPipelineCli(['--output-dir', './out'], {}, {
        log: (message) => logs.push(message),
        warn: (message) => warnings.push(message),
        runPipeline: async (options) => {
          for (const operator of OPERATORS) {
            options.onOperatorStart?.(operator);
            options.onOperatorComplete?.(results[operator]);
          }
          return { firstRun: true, seeded: false, operators: results };
        },
      }),
    ).rejects.toThrow(/First-ever Stops build failed for Operator\(s\): CTB/);

    expect(warnings).toContain('CTB: failed after 0.3s: CTB upstream failure');
  });

  it('fails the command when every Operator fails on an incremental build', async () => {
    const logs: string[] = [];
    const warnings: string[] = [];
    const results = {
      KMB: failedResult('KMB', 'KMB failure', 100),
      CTB: failedResult('CTB', 'CTB failure', 100),
      NLB: failedResult('NLB', 'NLB failure', 100),
      GMB: failedResult('GMB', 'GMB failure', 100),
    } as Record<Operator, OperatorRunResult>;

    await expect(
      runStopsPipelineCli(['--output-dir', './out'], {}, {
        log: (message) => logs.push(message),
        warn: (message) => warnings.push(message),
        runPipeline: async (options) => {
          for (const operator of OPERATORS) {
            options.onOperatorStart?.(operator);
            options.onOperatorComplete?.(results[operator]);
          }
          return { firstRun: false, seeded: true, operators: results };
        },
      }),
    ).rejects.toThrow(/All Operators failed: KMB, CTB, NLB, GMB/);

    expect(warnings).toHaveLength(4);
  });
});

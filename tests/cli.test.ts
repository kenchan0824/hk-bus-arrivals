import { describe, expect, it } from 'vitest';
import { parseCliOptions } from '../src/pipeline/cli';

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
});

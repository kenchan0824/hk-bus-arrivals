import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  runStopsPipeline,
  type OperatorCrawler,
  type PipelineFileSystem,
} from '../src/pipeline';
import { OPERATORS, serializeStopsDocument, type Operator, type Stop } from '../src/shared';
import type { FetchLike } from '../src/shared/http';

function fixtureText(relativePath: string): string {
  return readFileSync(new URL(`./fixtures/${relativePath}`, import.meta.url), 'utf8');
}

function jsonResponse(body: string, status = 200, statusText = 'OK'): Response {
  return new Response(body, {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Injected network serving the recorded raw Operator API snapshots.
 * No live API calls are made.
 */
function createRecordedOperatorFetch(options: { production?: Record<string, string> } = {}): FetchLike {
  return async (url) => {
    if (url.startsWith('https://production.test/')) {
      const name = url.slice('https://production.test/'.length);
      const body = options.production?.[name];
      if (body !== undefined) {
        return jsonResponse(body);
      }
      return new Response('not found', { status: 404, statusText: 'Not Found' });
    }

    if (url === 'https://data.etabus.gov.hk/v1/transport/kmb/stop') {
      return jsonResponse(fixtureText('kmb/stop.json'));
    }
    if (url === 'https://rt.data.gov.hk/v2/transport/citybus/route/CTB') {
      return jsonResponse(fixtureText('ctb/route-list.json'));
    }
    const ctbRouteStop = /^https:\/\/rt\.data\.gov\.hk\/v2\/transport\/citybus\/route-stop\/CTB\/([^/]+)\/(inbound|outbound)$/.exec(url);
    if (ctbRouteStop) {
      return jsonResponse(fixtureText(`ctb/route-stop-${ctbRouteStop[1]}-${ctbRouteStop[2]}.json`));
    }
    const ctbStop = /^https:\/\/rt\.data\.gov\.hk\/v2\/transport\/citybus\/stop\/([^/]+)$/.exec(url);
    if (ctbStop) {
      return jsonResponse(fixtureText(`ctb/stop-${ctbStop[1]}.json`));
    }
    if (url === 'https://rt.data.gov.hk/v2/transport/nlb/route.php?action=list') {
      return jsonResponse(fixtureText('nlb/route-list.json'));
    }
    const nlbStopList = /^https:\/\/rt\.data\.gov\.hk\/v2\/transport\/nlb\/stop\.php\?action=list&routeId=(.+)$/.exec(url);
    if (nlbStopList) {
      return jsonResponse(fixtureText(`nlb/stop-list-${nlbStopList[1]}.json`));
    }
    if (url === 'https://data.etagmb.gov.hk/route') {
      return jsonResponse(fixtureText('gmb/routes.json'));
    }
    const gmbRoute = /^https:\/\/data\.etagmb\.gov\.hk\/route\/(HKI|KLN|NT)\/([^/]+)$/.exec(url);
    if (gmbRoute) {
      return jsonResponse(fixtureText(`gmb/route-${gmbRoute[1]}-${gmbRoute[2]}.json`));
    }
    const gmbRouteStop = /^https:\/\/data\.etagmb\.gov\.hk\/route-stop\/(\d+)\/(\d+)$/.exec(url);
    if (gmbRouteStop) {
      return jsonResponse(fixtureText(`gmb/route-stop-${gmbRouteStop[1]}-${gmbRouteStop[2]}.json`));
    }
    if (
      url ===
      'https://portal.csdi.gov.hk/csdi-webpage/file-api?dataset_id=td_rcd_1638874728005_80512&format=geojson&layer_name=STOP_GMB'
    ) {
      return jsonResponse(fixtureText('gmb/stop-gmb.geojson'));
    }
    return new Response('not found', { status: 404, statusText: 'Not Found' });
  };
}

const temporaryDirectories: string[] = [];

async function makeOutputDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'hkba-pipeline-'));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  const { rm } = await import('node:fs/promises');
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const fixedNow = () => new Date('2026-12-24T05:30:12.000Z');
const oldUpdatedAt = '2026-12-20T00:00:00.000Z';
const ALL_FILENAMES = [
  'stops-CTB.json',
  'stops-GMB.json',
  'stops-KMB.json',
  'stops-NLB.json',
  'stops-meta.json',
];

function makeStop(operator: Operator, stopId: string): Stop {
  return {
    operator,
    stop_id: stopId,
    name_tc: `中文-${stopId}`,
    name_sc: `中文-${stopId}`,
    name_en: `Stop ${stopId}`,
    lat: 22.3193,
    lon: 114.1694,
    geohash: 'wecnvzp',
  };
}

function makeDocument(operator: Operator, stopIds: readonly string[]): string {
  return serializeStopsDocument(
    operator,
    stopIds.map((stopId) => makeStop(operator, stopId)),
  );
}

function sha1OfText(text: string): string {
  return createHash('sha1').update(Buffer.from(text, 'utf8')).digest('hex');
}

function stopsCountOf(document: string): number {
  return (JSON.parse(document) as { stops: unknown[] }).stops.length;
}

interface MetaEntryLiteral {
  updated_at: string;
  stops_count: number;
  sha1: string;
}

async function writePreviousState(
  outputDir: string,
  documents: Partial<Record<Operator, string>>,
  updatedAt = oldUpdatedAt,
): Promise<{ metaText: string; entries: Partial<Record<Operator, MetaEntryLiteral>> }> {
  const entries: Partial<Record<Operator, MetaEntryLiteral>> = {};
  for (const operator of OPERATORS) {
    const document = documents[operator];
    if (document === undefined) continue;
    await writeFile(join(outputDir, `stops-${operator}.json`), document, 'utf8');
    entries[operator] = {
      updated_at: updatedAt,
      stops_count: stopsCountOf(document),
      sha1: sha1OfText(document),
    };
  }
  const metaText = `${JSON.stringify({ schema_version: 1, operators: entries }, null, 2)}\n`;
  await writeFile(join(outputDir, 'stops-meta.json'), metaText, 'utf8');
  return { metaText, entries };
}

function makeProductionSeed(
  documents: Record<Operator, string>,
  updatedAt = '2026-12-23T21:30:00.000Z',
): { production: Record<string, string>; metaText: string } {
  const entries: Partial<Record<Operator, MetaEntryLiteral>> = {};
  for (const operator of OPERATORS) {
    const document = documents[operator];
    entries[operator] = {
      updated_at: updatedAt,
      stops_count: stopsCountOf(document),
      sha1: sha1OfText(document),
    };
  }
  const metaText = `${JSON.stringify(
    { schema_version: 1, operators: entries },
    null,
    2,
  )}\n`;
  const production: Record<string, string> = { 'stops-meta.json': metaText };
  for (const operator of OPERATORS) {
    production[`stops-${operator}.json`] = documents[operator];
  }
  return { production, metaText };
}

function makeCrawlers(
  documents: Partial<Record<Operator, string>>,
  delays: Partial<Record<Operator, number>> = {},
): Partial<Record<Operator, OperatorCrawler>> {
  const crawlers: Partial<Record<Operator, OperatorCrawler>> = {};
  for (const operator of OPERATORS) {
    const document = documents[operator];
    if (document === undefined) continue;
    crawlers[operator] = async () => {
      const delay = delays[operator];
      if (delay !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      return document;
    };
  }
  return crawlers;
}

function allDocuments(suffix: string): Record<Operator, string> {
  return {
    KMB: makeDocument('KMB', [`KMB-${suffix}-1`, `KMB-${suffix}-2`]),
    CTB: makeDocument('CTB', [`CTB-${suffix}-1`]),
    NLB: makeDocument('NLB', [`NLB-${suffix}-1`, `NLB-${suffix}-2`, `NLB-${suffix}-3`]),
    GMB: makeDocument('GMB', [`GMB-${suffix}-1`]),
  };
}

async function readMeta(outputDir: string): Promise<{
  schema_version: number;
  operators: Partial<Record<Operator, MetaEntryLiteral>>;
}> {
  return JSON.parse(await readFile(join(outputDir, 'stops-meta.json'), 'utf8')) as {
    schema_version: number;
    operators: Partial<Record<Operator, MetaEntryLiteral>>;
  };
}

describe('runStopsPipeline', () => {
  it('runs all four Operator crawls and writes the four Stop files and meta', async () => {
    const outputDir = await makeOutputDir();

    const result = await runStopsPipeline({
      outputDir,
      fetch: createRecordedOperatorFetch(),
      httpOptions: { maxRetries: 0, sleep: async () => {} },
      now: fixedNow,
    });

    expect(result.firstRun).toBe(true);
    expect(await readdir(outputDir)).toEqual(
      expect.arrayContaining([
        'stops-KMB.json',
        'stops-CTB.json',
        'stops-NLB.json',
        'stops-GMB.json',
        'stops-meta.json',
      ]),
    );

    const meta = JSON.parse(await readFile(join(outputDir, 'stops-meta.json'), 'utf8')) as {
      schema_version: number;
      operators: Record<Operator, { updated_at: string; stops_count: number; sha1: string }>;
    };
    expect(meta.schema_version).toBe(1);
    expect(Object.keys(meta.operators).sort()).toEqual([...OPERATORS].sort());

    for (const operator of OPERATORS) {
      const fileBytes = await readFile(join(outputDir, `stops-${operator}.json`));
      const document = JSON.parse(fileBytes.toString('utf8')) as {
        schema_version: number;
        operator: Operator;
        stops: Stop[];
      };
      expect(document.schema_version).toBe(1);
      expect(document.operator).toBe(operator);
      expect(document.stops.length).toBeGreaterThan(0);

      const entry = meta.operators[operator];
      expect(entry.sha1).toBe(createHash('sha1').update(fileBytes).digest('hex'));
      expect(entry.stops_count).toBe(document.stops.length);
      expect(entry.updated_at).toBe(fixedNow().toISOString());

      for (const stop of document.stops) {
        expect(stop.operator).toBe(operator);
        expect(stop.geohash).toMatch(/^[0123456789bcdefghjkmnpqrstuvwxyz]{7}$/);
      }
    }
    expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
  });

  describe('production seeding', () => {
    it('seeds the working directory from the production deployment before Operators start', async () => {
      const outputDir = await makeOutputDir();
      const productionDocuments = allDocuments('prod');
      const { production, metaText: productionMeta } = makeProductionSeed(productionDocuments);

      const baseFetch = createRecordedOperatorFetch({ production });
      const requestedUrls: string[] = [];
      const fetchImpl: FetchLike = async (url, init) => {
        requestedUrls.push(url);
        return baseFetch(url, init);
      };

      const result = await runStopsPipeline({
        outputDir,
        productionBaseUrl: 'https://production.test/',
        fetch: fetchImpl,
        crawlers: makeCrawlers(productionDocuments),
        now: () => new Date('2026-12-24T05:30:12.000Z'),
      });

      expect(result.seeded).toBe(true);
      expect(result.firstRun).toBe(false);
      expect(requestedUrls).toContain('https://production.test/stops-meta.json');
      for (const operator of OPERATORS) {
        expect(requestedUrls).toContain(`https://production.test/stops-${operator}.json`);
        expect(await readFile(join(outputDir, `stops-${operator}.json`), 'utf8')).toBe(
          productionDocuments[operator],
        );
        expect(result.operators[operator].status).toBe('unchanged');
      }
      expect(await readFile(join(outputDir, 'stops-meta.json'), 'utf8')).toBe(productionMeta);
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
    });

    it('seeds production files even when Operators produce new content', async () => {
      const outputDir = await makeOutputDir();
      const productionDocuments = allDocuments('prod');
      const { production } = makeProductionSeed(productionDocuments);

      const freshDocuments = allDocuments('fresh');
      const result = await runStopsPipeline({
        outputDir,
        productionBaseUrl: 'https://production.test',
        fetch: createRecordedOperatorFetch({ production }),
        crawlers: makeCrawlers(freshDocuments),
        now: fixedNow,
      });

      expect(result.seeded).toBe(true);
      expect(result.firstRun).toBe(false);
      const meta = await readMeta(outputDir);
      for (const operator of OPERATORS) {
        expect(result.operators[operator].status).toBe('updated');
        expect(meta.operators[operator]).toEqual({
          updated_at: fixedNow().toISOString(),
          stops_count: stopsCountOf(freshDocuments[operator]),
          sha1: sha1OfText(freshDocuments[operator]),
        });
      }
    });

    it('tolerates a first-ever build with no production deployment', async () => {
      const outputDir = await makeOutputDir();
      const documents = allDocuments('first');
      const requestedUrls: string[] = [];
      const baseFetch = createRecordedOperatorFetch();
      const fetchImpl: FetchLike = async (url, init) => {
        requestedUrls.push(url);
        return baseFetch(url, init);
      };

      const result = await runStopsPipeline({
        outputDir,
        fetch: fetchImpl,
        crawlers: makeCrawlers(documents),
        now: fixedNow,
      });

      expect(result.seeded).toBe(false);
      expect(result.firstRun).toBe(true);
      expect(requestedUrls).toEqual([]);
      for (const operator of OPERATORS) {
        expect(await readFile(join(outputDir, `stops-${operator}.json`), 'utf8')).toBe(
          documents[operator],
        );
      }
    });

    it('tolerates a production URL that has no published meta yet', async () => {
      const outputDir = await makeOutputDir();
      const documents = allDocuments('first');
      const requestedUrls: string[] = [];
      const baseFetch = createRecordedOperatorFetch();
      const fetchImpl: FetchLike = async (url, init) => {
        requestedUrls.push(url);
        return baseFetch(url, init);
      };

      const result = await runStopsPipeline({
        outputDir,
        productionBaseUrl: 'https://production.test',
        fetch: fetchImpl,
        httpOptions: { maxRetries: 0, sleep: async () => {} },
        crawlers: makeCrawlers(documents),
        now: fixedNow,
      });

      expect(result.seeded).toBe(false);
      expect(result.firstRun).toBe(true);
      expect(requestedUrls).toEqual(['https://production.test/stops-meta.json']);
      for (const operator of OPERATORS) {
        expect(await readFile(join(outputDir, `stops-${operator}.json`), 'utf8')).toBe(
          documents[operator],
        );
      }
    });
  });

  describe('hash-gated meta flow', () => {
    it('discards the candidate and leaves meta untouched (no meta write) when SHA-1 matches', async () => {
      const outputDir = await makeOutputDir();
      const documents = allDocuments('same');
      await writePreviousState(outputDir, documents);
      const metaPath = join(outputDir, 'stops-meta.json');
      const metaBefore = await readFile(metaPath, 'utf8');
      const mtimeBefore = (await stat(metaPath)).mtimeMs;
      await new Promise((resolve) => setTimeout(resolve, 20));

      const result = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(documents),
        now: () => new Date('2026-12-25T00:00:00.000Z'),
      });

      expect(result.operators.KMB.status).toBe('unchanged');
      expect(result.operators.CTB.status).toBe('unchanged');
      expect(result.operators.NLB.status).toBe('unchanged');
      expect(result.operators.GMB.status).toBe('unchanged');
      expect(await readFile(metaPath, 'utf8')).toBe(metaBefore);
      expect((await stat(metaPath)).mtimeMs).toBe(mtimeBefore);
      for (const operator of OPERATORS) {
        expect(await readFile(join(outputDir, `stops-${operator}.json`), 'utf8')).toBe(
          documents[operator],
        );
      }
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
    });

    it('atomically replaces only the Operator whose SHA-1 changed and updates only its meta entry', async () => {
      const outputDir = await makeOutputDir();
      const previousDocuments = allDocuments('old');
      await writePreviousState(outputDir, previousDocuments);
      const oldEntries = (await readMeta(outputDir)).operators;

      const newKmb = makeDocument('KMB', ['KMB-new-1', 'KMB-new-2', 'KMB-new-3', 'KMB-new-4']);
      const nextDocuments = { ...previousDocuments, KMB: newKmb };
      const result = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(nextDocuments),
        now: fixedNow,
      });

      expect(result.operators.KMB.status).toBe('updated');
      expect(result.operators.CTB.status).toBe('unchanged');
      expect(result.operators.NLB.status).toBe('unchanged');
      expect(result.operators.GMB.status).toBe('unchanged');

      const meta = await readMeta(outputDir);
      expect(meta.operators.KMB).toEqual({
        updated_at: fixedNow().toISOString(),
        stops_count: 4,
        sha1: sha1OfText(newKmb),
      });
      expect(meta.operators.KMB?.sha1).toBe(sha1OfText(newKmb));
      expect(meta.operators.CTB).toEqual(oldEntries.CTB);
      expect(meta.operators.NLB).toEqual(oldEntries.NLB);
      expect(meta.operators.GMB).toEqual(oldEntries.GMB);

      const kmbBytes = await readFile(join(outputDir, 'stops-KMB.json'));
      expect(kmbBytes.toString('utf8')).toBe(newKmb);
      expect(meta.operators.KMB?.sha1).toBe(createHash('sha1').update(kmbBytes).digest('hex'));
      expect(meta.operators.KMB?.stops_count).toBe(
        (JSON.parse(kmbBytes.toString('utf8')) as { stops: unknown[] }).stops.length,
      );

      for (const operator of ['CTB', 'NLB', 'GMB'] as const) {
        expect(await readFile(join(outputDir, `stops-${operator}.json`), 'utf8')).toBe(
          previousDocuments[operator],
        );
      }
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
    });

    it('initialises meta and does not lose parallel updates from different Operators', async () => {
      const outputDir = await makeOutputDir();
      const documents = allDocuments('init');
      let tick = 0;
      const result = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(documents, { KMB: 20, CTB: 15, NLB: 10, GMB: 5 }),
        now: () => new Date(Date.UTC(2026, 11, 24, 5, 30, tick++)),
      });

      expect(result.firstRun).toBe(true);
      const meta = await readMeta(outputDir);
      const timestamps = new Set<string>();
      for (const operator of OPERATORS) {
        const entry = meta.operators[operator];
        expect(entry).toMatchObject({
          stops_count: stopsCountOf(documents[operator]),
          sha1: sha1OfText(documents[operator]),
        });
        expect(entry?.updated_at).toBeDefined();
        timestamps.add(entry!.updated_at);
      }
      expect(timestamps.size).toBe(4);
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
    });

    it('updates different Operator meta entries in parallel without losing updates', async () => {
      const outputDir = await makeOutputDir();
      const previousDocuments = allDocuments('old');
      await writePreviousState(outputDir, previousDocuments);
      const nextDocuments = allDocuments('new');

      const result = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(nextDocuments, { KMB: 25, CTB: 0, NLB: 15, GMB: 5 }),
        now: fixedNow,
      });

      for (const operator of OPERATORS) {
        expect(result.operators[operator].status).toBe('updated');
      }
      const meta = await readMeta(outputDir);
      expect(Object.keys(meta.operators).sort()).toEqual([...OPERATORS].sort());
      for (const operator of OPERATORS) {
        expect(meta.operators[operator]).toEqual({
          updated_at: fixedNow().toISOString(),
          stops_count: stopsCountOf(nextDocuments[operator]),
          sha1: sha1OfText(nextDocuments[operator]),
        });
        expect(await readFile(join(outputDir, `stops-${operator}.json`), 'utf8')).toBe(
          nextDocuments[operator],
        );
      }
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
    });
  });

  describe('failure isolation', () => {
    it('keeps a failed Operator previous Stop file and meta entry while others refresh', async () => {
      const outputDir = await makeOutputDir();
      const previousDocuments = allDocuments('old');
      const previous = await writePreviousState(outputDir, previousDocuments);
      const nextDocuments = allDocuments('new');

      const crawlers = makeCrawlers(nextDocuments);
      crawlers.CTB = async () => {
        throw new Error('CTB upstream failure');
      };

      const result = await runStopsPipeline({
        outputDir,
        crawlers,
        now: fixedNow,
      });

      expect(result.firstRun).toBe(false);
      expect(result.operators.CTB).toMatchObject({ status: 'failed' });
      expect(result.operators.KMB.status).toBe('updated');
      expect(result.operators.NLB.status).toBe('updated');
      expect(result.operators.GMB.status).toBe('updated');

      const meta = await readMeta(outputDir);
      expect(meta.operators.CTB).toEqual(previous.entries.CTB);
      expect(meta.operators.KMB?.sha1).toBe(sha1OfText(nextDocuments.KMB));
      expect(meta.operators.NLB?.sha1).toBe(sha1OfText(nextDocuments.NLB));
      expect(meta.operators.GMB?.sha1).toBe(sha1OfText(nextDocuments.GMB));

      expect(await readFile(join(outputDir, 'stops-CTB.json'), 'utf8')).toBe(
        previousDocuments.CTB,
      );
      expect(await readFile(join(outputDir, 'stops-KMB.json'), 'utf8')).toBe(nextDocuments.KMB);
      // No leftover temp files or meta lock.
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
    });

    it('cleans up candidate temp files and releases the lock when a failure happens before rename', async () => {
      const outputDir = await makeOutputDir();
      const previousDocuments = allDocuments('old');
      const previous = await writePreviousState(outputDir, previousDocuments);
      const nextDocuments = allDocuments('new');

      let calls = 0;
      const result = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(nextDocuments),
        now: () => {
          calls += 1;
          if (calls === 1) {
            throw new Error('clock failure before meta write');
          }
          return fixedNow();
        },
      });

      // One Operator failed after writing its candidate temp file; it is isolated
      // only if the clock failure hit a single Operator, otherwise every failed
      // Operator still leaves its previous files untouched and no temp behind.
      const failed = OPERATORS.filter((operator) => result.operators[operator].status === 'failed');
      expect(failed.length).toBeGreaterThanOrEqual(1);
      const meta = await readMeta(outputDir);
      for (const operator of failed) {
        expect(await readFile(join(outputDir, `stops-${operator}.json`), 'utf8')).toBe(
          previousDocuments[operator],
        );
        expect(meta.operators[operator]).toEqual(previous.entries[operator]);
      }
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);

      // The lock was released, so a subsequent run can publish the previously failed Operator.
      const retry = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(nextDocuments),
        now: fixedNow,
      });
      for (const operator of OPERATORS) {
        expect(retry.operators[operator].status).toBe(
          failed.includes(operator) ? 'updated' : 'unchanged',
        );
      }
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
    });

    it('isolates a corrupt meta failure across all Operators and recovers once repaired', async () => {
      const outputDir = await makeOutputDir();
      const previousDocuments = allDocuments('old');
      await writePreviousState(outputDir, previousDocuments);
      await writeFile(join(outputDir, 'stops-meta.json'), '{ broken', 'utf8');

      const result = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(allDocuments('new')),
        now: fixedNow,
      });

      expect(result.firstRun).toBe(true);
      for (const operator of OPERATORS) {
        expect(result.operators[operator].status).toBe('failed');
        expect(await readFile(join(outputDir, `stops-${operator}.json`), 'utf8')).toBe(
          previousDocuments[operator],
        );
      }
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);

      // The lock was released; removing corrupt meta lets a later complete run succeed.
      await rm(join(outputDir, 'stops-meta.json'));
      const retry = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(allDocuments('new')),
        now: fixedNow,
      });
      expect(retry.firstRun).toBe(true);
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
      for (const operator of OPERATORS) {
        expect(retry.operators[operator].status).toBe('updated');
      }
    });

    it('restores the previous Stop file and meta entry when meta rename fails', async () => {
      const outputDir = await makeOutputDir();
      const previousDocuments = allDocuments('old');
      const previous = await writePreviousState(outputDir, previousDocuments);
      const nextDocuments = allDocuments('new');
      const metaPath = join(outputDir, 'stops-meta.json');
      let failedMetaRename = false;
      const fs: Partial<PipelineFileSystem> = {
        rename: async (from, to) => {
          if (to === metaPath && !failedMetaRename) {
            failedMetaRename = true;
            throw new Error('injected meta rename failure');
          }
          await rename(from, to);
        },
      };

      const result = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(nextDocuments),
        now: fixedNow,
        fs,
      });

      expect(failedMetaRename).toBe(true);
      const failedOperators = OPERATORS.filter(
        (operator) => result.operators[operator].status === 'failed',
      );
      expect(failedOperators).toHaveLength(1);
      const failedOperator = failedOperators[0]!;
      expect(await readFile(join(outputDir, `stops-${failedOperator}.json`), 'utf8')).toBe(
        previousDocuments[failedOperator],
      );
      const meta = await readMeta(outputDir);
      expect(meta.operators[failedOperator]).toEqual(previous.entries[failedOperator]);

      for (const operator of OPERATORS) {
        if (operator === failedOperator) continue;
        expect(result.operators[operator].status).toBe('updated');
        expect(await readFile(join(outputDir, `stops-${operator}.json`), 'utf8')).toBe(
          nextDocuments[operator],
        );
        const entry = meta.operators[operator]!;
        expect(entry).toEqual({
          updated_at: fixedNow().toISOString(),
          stops_count: stopsCountOf(nextDocuments[operator]),
          sha1: sha1OfText(nextDocuments[operator]),
        });
        const bytes = await readFile(join(outputDir, `stops-${operator}.json`));
        expect(entry.sha1).toBe(createHash('sha1').update(bytes).digest('hex'));
      }
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);

      // The lock was released, so retrying publishes the previously failed Operator.
      const retry = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(nextDocuments),
        now: fixedNow,
      });
      expect(retry.operators[failedOperator].status).toBe('updated');
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
    });

    it('cleans up the candidate temp file when writing it fails', async () => {
      const outputDir = await makeOutputDir();
      const previousDocuments = allDocuments('old');
      const previous = await writePreviousState(outputDir, previousDocuments);
      const nextDocuments = allDocuments('new');
      let injected = false;
      const fs: Partial<PipelineFileSystem> = {
        writeFile: async (path, text) => {
          await writeFile(path, text, 'utf8');
          if (!injected && path.includes(`stops-KMB.json.tmp-`)) {
            injected = true;
            throw new Error('injected candidate write failure');
          }
        },
      };

      const result = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(nextDocuments),
        now: fixedNow,
        fs,
      });

      expect(injected).toBe(true);
      expect(result.operators.KMB).toMatchObject({ status: 'failed' });
      expect(await readFile(join(outputDir, 'stops-KMB.json'), 'utf8')).toBe(
        previousDocuments.KMB,
      );
      expect((await readMeta(outputDir)).operators.KMB).toEqual(previous.entries.KMB);
      for (const operator of ['CTB', 'NLB', 'GMB'] as const) {
        expect(result.operators[operator].status).toBe('updated');
        expect(await readFile(join(outputDir, `stops-${operator}.json`), 'utf8')).toBe(
          nextDocuments[operator],
        );
      }
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
    });

    it('isolates a failed Operator on a first-ever build and publishes successful Operators', async () => {
      const outputDir = await makeOutputDir();
      const documents = allDocuments('first');
      const crawlers = makeCrawlers(documents);
      crawlers.NLB = async () => {
        throw new Error('NLB failure');
      };

      const result = await runStopsPipeline({
        outputDir,
        crawlers,
        now: fixedNow,
      });

      expect(result.firstRun).toBe(true);
      expect(result.operators.NLB).toMatchObject({
        status: 'failed',
        error: expect.objectContaining({ message: 'NLB failure' }),
      });
      expect(result.operators.KMB.status).toBe('updated');
      expect(result.operators.CTB.status).toBe('updated');
      expect(result.operators.GMB.status).toBe('updated');

      expect((await readdir(outputDir)).sort()).toEqual([
        'stops-CTB.json',
        'stops-GMB.json',
        'stops-KMB.json',
        'stops-meta.json',
      ]);
      const meta = await readMeta(outputDir);
      expect(meta.operators.NLB).toBeUndefined();
      for (const operator of ['KMB', 'CTB', 'GMB'] as const) {
        expect(await readFile(join(outputDir, `stops-${operator}.json`), 'utf8')).toBe(
          documents[operator],
        );
        expect(meta.operators[operator]).toEqual({
          updated_at: fixedNow().toISOString(),
          stops_count: stopsCountOf(documents[operator]),
          sha1: sha1OfText(documents[operator]),
        });
      }
    });

    it('publishes successful Operators when an Operator fails with only a partial previous set', async () => {
      const outputDir = await makeOutputDir();
      await writeFile(
        join(outputDir, 'stops-KMB.json'),
        makeDocument('KMB', ['KMB-stale-1']),
        'utf8',
      );
      const documents = allDocuments('first');
      const crawlers = makeCrawlers(documents);
      crawlers.NLB = async () => {
        throw new Error('NLB failure');
      };

      const result = await runStopsPipeline({
        outputDir,
        crawlers,
        now: fixedNow,
      });

      expect(result.firstRun).toBe(true);
      expect(result.operators.NLB.status).toBe('failed');
      expect(result.operators.KMB.status).toBe('updated');
      expect(result.operators.CTB.status).toBe('updated');
      expect(result.operators.GMB.status).toBe('updated');
      expect((await readdir(outputDir)).sort()).toEqual([
        'stops-CTB.json',
        'stops-GMB.json',
        'stops-KMB.json',
        'stops-meta.json',
      ]);
      expect(await readFile(join(outputDir, 'stops-KMB.json'), 'utf8')).toBe(documents.KMB);
      expect((await readMeta(outputDir)).operators.NLB).toBeUndefined();
    });

    it('publishes successful Operators when an Operator fails with partial/empty meta', async () => {
      const outputDir = await makeOutputDir();
      await writeFile(
        join(outputDir, 'stops-meta.json'),
        `${JSON.stringify({ schema_version: 1, operators: {} }, null, 2)}\n`,
        'utf8',
      );
      const documents = allDocuments('first');
      const crawlers = makeCrawlers(documents);
      crawlers.GMB = async () => {
        throw new Error('GMB failure');
      };

      const result = await runStopsPipeline({
        outputDir,
        crawlers,
        now: fixedNow,
      });

      expect(result.firstRun).toBe(true);
      expect(result.operators.GMB.status).toBe('failed');
      expect(result.operators.KMB.status).toBe('updated');
      expect(result.operators.CTB.status).toBe('updated');
      expect(result.operators.NLB.status).toBe('updated');
      expect((await readdir(outputDir)).sort()).toEqual([
        'stops-CTB.json',
        'stops-KMB.json',
        'stops-NLB.json',
        'stops-meta.json',
      ]);
      const meta = await readMeta(outputDir);
      expect(meta.operators.GMB).toBeUndefined();
      expect(meta.operators.KMB?.sha1).toBe(sha1OfText(documents.KMB));
    });

    it('keeps a failed Operator previous file and meta entry when meta is inconsistent', async () => {
      const outputDir = await makeOutputDir();
      const previousDocuments = allDocuments('old');
      const previous = await writePreviousState(outputDir, previousDocuments);
      // Corrupt one Stop file so its bytes no longer match the meta sha1.
      await writeFile(join(outputDir, 'stops-CTB.json'), makeDocument('CTB', ['CTB-tampered']), 'utf8');
      const documents = allDocuments('new');
      const crawlers = makeCrawlers(documents);
      crawlers.KMB = async () => {
        throw new Error('KMB failure');
      };

      const result = await runStopsPipeline({
        outputDir,
        crawlers,
        now: fixedNow,
      });

      expect(result.firstRun).toBe(true);
      expect(result.operators.KMB.status).toBe('failed');
      expect(result.operators.CTB.status).toBe('updated');
      expect(result.operators.NLB.status).toBe('updated');
      expect(result.operators.GMB.status).toBe('updated');
      expect(await readFile(join(outputDir, 'stops-KMB.json'), 'utf8')).toBe(
        previousDocuments.KMB,
      );
      const meta = await readMeta(outputDir);
      expect(meta.operators.KMB).toEqual(previous.entries.KMB);
      for (const operator of ['CTB', 'NLB', 'GMB'] as const) {
        expect(meta.operators[operator]?.sha1).toBe(sha1OfText(documents[operator]));
      }
      expect((await readdir(outputDir)).sort()).toEqual(ALL_FILENAMES);
    });

    it('reports Operator start and completion callbacks with elapsed time', async () => {
      const outputDir = await makeOutputDir();
      const starts: Operator[] = [];
      const completions: Array<{ operator: Operator; status: string; elapsedMs: number }> = [];

      const result = await runStopsPipeline({
        outputDir,
        crawlers: makeCrawlers(allDocuments('first')),
        now: fixedNow,
        onOperatorStart: (operator) => starts.push(operator),
        onOperatorComplete: (operatorResult) => completions.push(operatorResult),
      });

      expect([...starts].sort()).toEqual([...OPERATORS].sort());
      expect(completions).toHaveLength(OPERATORS.length);
      expect(completions.map((completion) => completion.operator).sort()).toEqual(
        [...OPERATORS].sort(),
      );
      for (const operator of OPERATORS) {
        expect(result.operators[operator]).toMatchObject({ status: 'updated' });
        const completion = completions.find((entry) => entry.operator === operator);
        expect(completion?.status).toBe('updated');
        expect(completion?.elapsedMs).toBeGreaterThanOrEqual(0);
      }
    });
  });
});

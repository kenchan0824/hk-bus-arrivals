import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { crawlGmbStops } from '../src/operators/gmb';
import type { FetchLike } from '../src/shared';
import { HttpError } from '../src/shared/http';
import { validateStop, type Stop } from '../src/shared/stop';

const BASE_URL = 'https://data.etagmb.gov.hk';
const ROUTE_LIST_URL = `${BASE_URL}/route`;
const CSDI_URL =
  'https://portal.csdi.gov.hk/csdi-webpage/file-api?dataset_id=td_rcd_1638874728005_80512&format=geojson&layer_name=STOP_GMB';

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/gmb/${name}`, import.meta.url), 'utf8');
}

function fixtureJson<T = unknown>(name: string): T {
  return JSON.parse(fixture(name)) as T;
}

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  });
}

interface FixtureOptions {
  routeList?: unknown;
  routeStop?: (routeId: string, routeSeq: string) => Response | Promise<Response> | undefined;
  csdi?: () => Response | Promise<Response> | undefined;
  requests?: string[];
}

function createFixtureFetch(options: FixtureOptions = {}): FetchLike {
  return async (url) => {
    options.requests?.push(url);
    let body: string | undefined;

    if (url === ROUTE_LIST_URL) {
      body =
        options.routeList === undefined
          ? fixture('routes.json')
          : JSON.stringify(options.routeList);
    } else {
      const routeDetail = /^https:\/\/data\.etagmb\.gov\.hk\/route\/(HKI|KLN|NT)\/([^/]+)$/.exec(url);
      const routeStop = /^https:\/\/data\.etagmb\.gov\.hk\/route-stop\/(\d+)\/(\d+)$/.exec(url);

      if (routeDetail) {
        body = fixture(`route-${routeDetail[1]}-${routeDetail[2]}.json`);
      } else if (routeStop) {
        const override = options.routeStop?.(routeStop[1]!, routeStop[2]!);
        if (override !== undefined) return override;
        body = fixture(`route-stop-${routeStop[1]}-${routeStop[2]}.json`);
      } else if (url === CSDI_URL) {
        const override = options.csdi?.();
        if (override !== undefined) return override;
        body = fixture('stop-gmb.geojson');
      } else {
        throw new Error(`Unexpected fixture request: ${url}`);
      }
    }

    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
}

const expectedDocument = {
  schema_version: 1,
  operator: 'GMB',
  stops: [
    {
      operator: 'GMB',
      stop_id: '20000003',
      name_tc: '中環',
      name_sc: '中环',
      name_en: 'Central',
      lat: 22.3193,
      lon: 114.1694,
      geohash: 'wecnvzp',
    },
    {
      operator: 'GMB',
      stop_id: '20000004',
      name_tc: '旺角 (NT)',
      name_sc: '旺角',
      name_en: 'Mong Kok',
      lat: 22.3,
      lon: 114.1,
      geohash: 'wecnu7t',
    },
    {
      operator: 'GMB',
      stop_id: '20000005',
      name_tc: '大埔',
      name_sc: '大埔',
      name_en: 'Tai Po',
      lat: 22.4445,
      lon: 114.0222,
      geohash: 'wecpdtu',
    },
    {
      operator: 'GMB',
      stop_id: '20002655',
      name_tc: '銅鑼灣利園山道',
      name_sc: '铜锣湾利园山道',
      name_en: 'Causeway Bay Lee Garden Road',
      lat: 22.2783,
      lon: 114.1747,
      geohash: 'wecnwpe',
    },
  ],
};

const expectedDocumentText = `${JSON.stringify(expectedDocument, null, 2)}\n`;

describe('crawlGmbStops', () => {
  it('joins CSDI coordinates with route-stop names and serializes stops-GMB.json deterministically', async () => {
    const requests: string[] = [];
    const output = await crawlGmbStops({
      httpOptions: {
        fetch: createFixtureFetch({ requests }),
        sleep: async () => {},
      },
    });

    expect(output).toBe(expectedDocumentText);
    const parsed = JSON.parse(output) as {
      schema_version: number;
      operator: string;
      stops: Stop[];
    };
    expect(Object.keys(parsed)).toEqual(['schema_version', 'operator', 'stops']);
    expect(parsed).toEqual(expectedDocument);
    for (const stop of parsed.stops) {
      expect(() => validateStop(stop)).not.toThrow();
      expect(stop.geohash).toMatch(/^[0123456789bcdefghjkmnpqrstuvwxyz]{7}$/);
    }

    // Coordinates come from CSDI STOP_GMB and names come from route-stop responses.
    expect(requests).toContain(CSDI_URL);
    expect(requests).toContain(`${BASE_URL}/route-stop/2000001/1`);
    expect(requests).toContain(`${BASE_URL}/route-stop/2000101/1`);
    expect(requests).toContain(`${BASE_URL}/route-stop/2006408/1`);
    expect(requests).toContain(`${BASE_URL}/route-stop/2006408/2`);
    expect(requests).toContain(`${BASE_URL}/route-stop/2006410/1`);
  });

  it('merges duplicate Stop IDs deterministically with first non-blank names winning', async () => {
    const requests: string[] = [];
    const routeList = {
      type: 'Routes-All',
      version: '1.0',
      generated_timestamp: '2026-12-24T01:24:26+08:00',
      data: {
        routes: {
          HKI: ['10', '1', '10'],
          KLN: ['1'],
          NT: ['101'],
        },
        data_timestamp: '2026-12-24T01:20:00+08:00',
      },
    };

    const output = await crawlGmbStops({
      httpOptions: {
        fetch: createFixtureFetch({ routeList, requests }),
        sleep: async () => {},
      },
    });

    expect(output).toBe(expectedDocumentText);

    // Each route detail and route-stop pair is requested once despite repeated route codes and stops.
    for (const url of [
      `${BASE_URL}/route/HKI/1`,
      `${BASE_URL}/route/HKI/10`,
      `${BASE_URL}/route/KLN/1`,
      `${BASE_URL}/route/NT/101`,
    ]) {
      expect(requests.filter((request) => request === url)).toHaveLength(1);
    }
    for (const url of [
      `${BASE_URL}/route-stop/2000001/1`,
      `${BASE_URL}/route-stop/2000001/2`,
      `${BASE_URL}/route-stop/2000101/1`,
      `${BASE_URL}/route-stop/2006408/1`,
      `${BASE_URL}/route-stop/2006408/2`,
      `${BASE_URL}/route-stop/2006410/1`,
    ]) {
      expect(requests.filter((request) => request === url)).toHaveLength(1);
    }

    const byId = new Map(
      (JSON.parse(output) as { stops: Stop[] }).stops.map((stop) => [stop.stop_id, stop]),
    );
    // 20000004's TC name appears only on the NT route; blank names are filled from later records
    // while the first non-blank SC and EN names win.
    expect(byId.get('20000004')).toMatchObject({
      name_tc: '旺角 (NT)',
      name_sc: '旺角',
      name_en: 'Mong Kok',
    });
    // 20000003 appears on two routes; the first route's names win and blank SC falls back later.
    expect(byId.get('20000003')).toMatchObject({
      name_tc: '中環',
      name_sc: '中环',
      name_en: 'Central',
    });
    // 20002655 appears on three routes/directions; the first encountered names win.
    expect(byId.get('20002655')).toMatchObject({
      name_tc: '銅鑼灣利園山道',
      name_sc: '铜锣湾利园山道',
      name_en: 'Causeway Bay Lee Garden Road',
    });
  });

  it('uses the bounded worker pool with configurable concurrency and deterministic output', async () => {
    async function runCrawl(
      concurrency: number,
      routeCodes: Record<string, string[]>,
      delays: Record<string, number>,
    ): Promise<{ document: string; maxActive: number; requests: string[] }> {
      const requests: string[] = [];
      const baseFetch = createFixtureFetch({
        routeList: {
          type: 'Routes-All',
          version: '1.0',
          generated_timestamp: '2026-12-24T01:24:26+08:00',
          data: { routes: routeCodes, data_timestamp: '2026-12-24T01:20:00+08:00' },
        },
        requests,
      });
      let active = 0;
      let maxActive = 0;
      const fetchImpl: FetchLike = async (url, init) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          const delay = delays[url] ?? 0;
          if (delay > 0) {
            await new Promise((resolve) => setTimeout(resolve, delay));
          }
          return await baseFetch(url, init);
        } finally {
          active -= 1;
        }
      };

      const document = await crawlGmbStops({
        concurrency,
        httpOptions: { fetch: fetchImpl, sleep: async () => {} },
      });
      return { document, maxActive, requests };
    }

    const delays: Record<string, number> = {
      [`${BASE_URL}/route/HKI/1`]: 10,
      [`${BASE_URL}/route/HKI/10`]: 10,
      [`${BASE_URL}/route/KLN/1`]: 10,
      [`${BASE_URL}/route/NT/101`]: 10,
      [`${BASE_URL}/route-stop/2006408/1`]: 5,
      [`${BASE_URL}/route-stop/2006410/1`]: 5,
      [`${BASE_URL}/route-stop/2000001/1`]: 5,
      [`${BASE_URL}/route-stop/2000101/1`]: 5,
    };

    const sequential = await runCrawl(1, { HKI: ['10', '1'], KLN: ['1'], NT: ['101'] }, delays);
    const parallel = await runCrawl(3, { HKI: ['1', '10'], KLN: ['1'], NT: ['101'] }, delays);

    expect(sequential.maxActive).toBe(1);
    expect(parallel.maxActive).toBe(3);
    expect(parallel.document).toBe(sequential.document);
    expect(parallel.document).toBe(expectedDocumentText);
  });

  it('retries transient failures until the output is fetched and sends a browser-like User-Agent', async () => {
    const seenHeaders: Headers[] = [];
    let routeStopCalls = 0;
    const retriedUrl = `${BASE_URL}/route-stop/2006408/1`;
    const baseFetch = createFixtureFetch();
    const fetchImpl: FetchLike = async (url, init) => {
      seenHeaders.push(new Headers(init.headers));
      if (url === retriedUrl) {
        routeStopCalls += 1;
        if (routeStopCalls === 1) {
          return jsonResponse(
            { message: 'busy' },
            503,
            'Service Unavailable',
          );
        }
        if (routeStopCalls === 2) {
          throw new Error('socket hang up');
        }
      }
      return baseFetch(url, init);
    };

    const output = await crawlGmbStops({
      httpOptions: {
        fetch: fetchImpl,
        sleep: async () => {},
        maxRetries: 2,
        baseDelayMs: 100,
        maxDelayMs: 1_000,
        timeoutMs: 500,
      },
    });

    expect(routeStopCalls).toBe(3);
    expect(seenHeaders.length).toBeGreaterThan(0);
    for (const headers of seenHeaders) {
      expect(headers.get('user-agent')).toMatch(/^Mozilla\/5\.0 .*(Chrome|Safari)/);
      expect(headers.get('accept')).toContain('application/json');
    }
    expect(output).toBe(expectedDocumentText);
  });

  it('aborts and times out hung requests through the shared HTTP helper', async () => {
    let aborted = false;
    const fetchImpl: FetchLike = (url, init) => {
      if (url === ROUTE_LIST_URL) {
        return Promise.resolve(jsonResponse(fixtureJson('routes.json')));
      }
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      });
    };

    const error = await crawlGmbStops({
      httpOptions: {
        fetch: fetchImpl,
        sleep: async () => {},
        maxRetries: 0,
        timeoutMs: 10,
      },
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpError);
    expect((error as HttpError).attempts).toBe(1);
    expect(aborted).toBe(true);
  });

  it('rejects invalid concurrency before making requests', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return jsonResponse(fixtureJson('routes.json'));
    };

    for (const concurrency of [0, -2, 1.5, Number.NaN]) {
      await expect(
        crawlGmbStops({ concurrency, httpOptions: { fetch: fetchImpl } }),
      ).rejects.toThrow(RangeError);
    }
    expect(calls).toBe(0);
  });

  it('skips route-stop names that have no CSDI coordinates while publishing joinable stops', async () => {
    const baseFetch = createFixtureFetch();
    const fetchImpl: FetchLike = async (url, init) => {
      if (url === CSDI_URL) {
        const geoJson = fixtureJson<{ features: Array<{ properties: { STOP_ID: number } }> }>(
          'stop-gmb.geojson',
        );
        geoJson.features = geoJson.features.filter(
          (feature) => feature.properties.STOP_ID !== 20000003,
        );
        return jsonResponse(geoJson);
      }
      return baseFetch(url, init);
    };

    const output = await crawlGmbStops({
      httpOptions: { fetch: fetchImpl, sleep: async () => {} },
    });
    const document = JSON.parse(output) as { stops: Stop[] };

    expect(document.stops.map((stop) => stop.stop_id)).toEqual([
      '20000004',
      '20000005',
      '20002655',
    ]);
    for (const stop of document.stops) {
      expect(() => validateStop(stop)).not.toThrow();
    }
  });
});

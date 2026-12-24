import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { crawlCtbStops } from '../src/operators/ctb';
import { STOP_JSON_SCHEMA, validateStop, type Stop } from '../src/shared/stop';
import { createHttpClient, type FetchLike } from '../src/shared/http';
import Ajv from 'ajv';

const BASE = 'https://rt.data.gov.hk/v2/transport/citybus';

function ctbFixture(name: string): string {
  return readFileSync(new URL(`./fixtures/ctb/${name}`, import.meta.url), 'utf8');
}

interface RawRoute {
  co: string;
  route: string;
  orig_tc?: string;
  orig_en?: string;
  dest_tc?: string;
  dest_en?: string;
  orig_sc?: string;
  dest_sc?: string;
  data_timestamp?: string;
}

interface RawRouteStop {
  co: string;
  route: string;
  dir: string;
  seq: number;
  stop: string;
  data_timestamp?: string;
}

interface RawStop {
  stop: string;
  name_tc?: string | null;
  name_sc?: string | null;
  name_en?: string | null;
  lat: string | number;
  long: string | number;
  data_timestamp?: string;
}

function route(routeCode: string): RawRoute {
  return {
    co: 'CTB',
    route: routeCode,
    orig_tc: '原',
    orig_sc: '原',
    orig_en: 'Orig',
    dest_tc: '終',
    dest_sc: '终',
    dest_en: 'Dest',
    data_timestamp: '2026-12-24T00:00:00+08:00',
  };
}

function routeStop(routeCode: string, dir: 'I' | 'O', seq: number, stop: string): RawRouteStop {
  return {
    co: 'CTB',
    route: routeCode,
    dir,
    seq,
    stop,
    data_timestamp: '2026-12-24T00:00:00+08:00',
  };
}

function stopData(data: RawStop) {
  return {
    type: 'Stop',
    version: '2.0',
    generated_timestamp: '2026-12-24T00:00:00+08:00',
    data,
  };
}

function routeList(data: RawRoute[]) {
  return {
    type: 'RouteList',
    version: '2.0',
    generated_timestamp: '2026-12-24T00:00:00+08:00',
    data,
  };
}

function routeStopList(data: RawRouteStop[]) {
  return {
    type: 'RouteStop',
    version: '2.0',
    generated_timestamp: '2026-12-24T00:00:00+08:00',
    data,
  };
}

const rawStops: Record<string, RawStop> = {
  '002403': {
    stop: '002403',
    name_tc: '中環街市, 德輔道中',
    name_sc: '中环街市, 德辅道中',
    name_en: 'Central Market, Des Voeux Road Central',
    lat: '22.283948002091',
    long: '114.15630946053',
    data_timestamp: '2026-12-24T00:00:00+08:00',
  },
  '002737': {
    stop: '002737',
    name_tc: '砵典乍街, 德輔道中',
    name_sc: '砵典乍街, 德辅道中',
    name_en: 'Pottinger Street, Des Voeux Road Central',
    lat: '22.281899',
    long: '114.158242',
  },
  '002999': {
    stop: '002999',
    name_tc: '  金鐘站  ',
    name_sc: ' 金钟站 ',
    name_en: ' Admiralty Station ',
    lat: '22.278244',
    long: '114.162784',
  },
  '001111': {
    stop: '001111',
    name_tc: '灣仔碼頭',
    name_sc: '湾仔码头',
    name_en: 'Wan Chai Ferry Pier',
    lat: '22.279652',
    long: '114.173141',
  },
};

type RouteOverrides = Record<string, { inbound?: RawRouteStop[]; outbound?: RawRouteStop[] }>;

function makeFetch(options: {
  routes: RawRoute[];
  routeStops: RouteOverrides;
  stops?: Record<string, RawStop>;
}): { fetch: FetchLike; urls: string[]; headers: Headers[] } {
  const urls: string[] = [];
  const headers: Headers[] = [];
  const stops = options.stops ?? rawStops;
  const fetchImpl: FetchLike = async (url, init) => {
    urls.push(url);
    headers.push(new Headers(init.headers));
    if (url === `${BASE}/route/CTB`) {
      return new Response(JSON.stringify(routeList(options.routes)), { status: 200 });
    }
    const routeStopMatch = url.match(
      new RegExp(`^${BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/route-stop/CTB/([^/]+)/(inbound|outbound)$`),
    );
    if (routeStopMatch) {
      const routeCode = decodeURIComponent(routeStopMatch[1]!);
      const direction = routeStopMatch[2] as 'inbound' | 'outbound';
      const data = options.routeStops[routeCode]?.[direction] ?? [];
      return new Response(JSON.stringify(routeStopList(data)), { status: 200 });
    }
    const stopMatch = url.match(
      new RegExp(`^${BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/stop/([^/]+)$`),
    );
    if (stopMatch) {
      const stopId = decodeURIComponent(stopMatch[1]!);
      const raw = stops[stopId];
      if (raw === undefined) {
        return new Response('missing', { status: 404, statusText: 'Not Found' });
      }
      return new Response(JSON.stringify(stopData(raw)), { status: 200 });
    }
    return new Response('missing', { status: 404, statusText: 'Not Found' });
  };
  return { fetch: fetchImpl, urls, headers };
}

const fixtureRoutes = [route('10'), route('1'), route('1'), route('A21')];
const fixtureRouteStops: RouteOverrides = {
  '1': {
    inbound: [routeStop('1', 'I', 1, '002403'), routeStop('1', 'I', 2, '002737')],
    outbound: [routeStop('1', 'O', 1, '002737'), routeStop('1', 'O', 2, '002999')],
  },
  '10': {
    inbound: [routeStop('10', 'I', 1, '002403'), routeStop('10', 'I', 2, '001111')],
    outbound: [],
  },
  A21: {
    inbound: [],
    outbound: [routeStop('A21', 'O', 1, '001111'), routeStop('A21', 'O', 2, '002999')],
  },
};

function expectedStops(): Stop[] {
  const entries: Array<[string, '002403' | '002737' | '002999' | '001111']> = [
    ['001111', '001111'],
    ['002403', '002403'],
    ['002737', '002737'],
    ['002999', '002999'],
  ];
  const geohashes: Record<string, string> = {
    '001111': 'wecnwpf',
    '002403': 'wecnv8w',
    '002737': 'wecnv8r',
    '002999': 'wecntzd',
  };
  return entries.map(([stopId, rawId]) => {
    const raw = rawStops[rawId]!;
    return {
      operator: 'CTB',
      stop_id: stopId,
      name_tc: raw.name_tc!.trim(),
      name_sc: raw.name_sc!.trim(),
      name_en: raw.name_en!.trim(),
      lat: Number(raw.lat),
      lon: Number(raw.long),
      geohash: geohashes[stopId]!,
    };
  });
}

describe('crawlCtbStops', () => {
  it('normalizes recorded Citybus fixtures into the stops-CTB.json document', async () => {
    const { fetch } = makeFetch({ routes: fixtureRoutes, routeStops: fixtureRouteStops });

    const output = await crawlCtbStops({ httpOptions: { fetch } });

    expect(output.endsWith('\n')).toBe(true);
    const document = JSON.parse(output) as {
      schema_version: number;
      operator: string;
      stops: Stop[];
    };
    expect(document).toEqual({
      schema_version: 1,
      operator: 'CTB',
      stops: expectedStops(),
    });
    const ajv = new Ajv({ allErrors: true });
    const validateSchema = ajv.compile(STOP_JSON_SCHEMA);
    for (const stop of document.stops) {
      expect(validateSchema(stop)).toBe(true);
      expect(validateStop(stop)).toEqual(stop);
      expect(stop.geohash).toHaveLength(7);
    }
    expect(document.stops.map((stop) => stop.stop_id)).toEqual([
      '001111',
      '002403',
      '002737',
      '002999',
    ]);
  });

  it('processes recorded raw Citybus snapshots into stops-CTB.json', async () => {
    const requested: string[] = [];
    const escapedBase = BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const fetchImpl: FetchLike = async (url) => {
      requested.push(url);
      if (url === `${BASE}/route/CTB`) {
        return new Response(ctbFixture('route-list.json'), { status: 200 });
      }
      const routeStopMatch = new RegExp(
        `^${escapedBase}/route-stop/CTB/1/(inbound|outbound)$`,
      ).exec(url);
      if (routeStopMatch) {
        return new Response(ctbFixture(`route-stop-1-${routeStopMatch[1]}.json`), {
          status: 200,
        });
      }
      const stopMatch = new RegExp(`^${escapedBase}/stop/([^/]+)$`).exec(url);
      if (stopMatch) {
        return new Response(ctbFixture(`stop-${stopMatch[1]}.json`), { status: 200 });
      }
      return new Response('missing', { status: 404, statusText: 'Not Found' });
    };

    const output = await crawlCtbStops({
      concurrency: 2,
      httpOptions: { fetch: fetchImpl, sleep: async () => {} },
    });

    const document = JSON.parse(output) as {
      schema_version: number;
      operator: string;
      stops: Stop[];
    };
    expect(document.operator).toBe('CTB');
    expect(document.stops.map((stop) => stop.stop_id)).toEqual([
      '001027',
      '001044',
      '002402',
      '002403',
    ]);
    const byId = new Map(document.stops.map((stop) => [stop.stop_id, stop]));
    expect(byId.get('001027')).toMatchObject({
      name_tc: '中環 (港澳碼頭)',
      name_sc: '中环 (港澳码头)',
      name_en: 'Central (Macao Ferry)',
      lat: Number('22.288274152091'),
      lon: Number('114.15042248053'),
    });
    expect(byId.get('002403')).toMatchObject({
      name_tc: '跑馬地 (上)',
      name_sc: '跑马地 (上)',
      name_en: 'Happy Valley (Upper)',
      lat: Number('22.264400182091'),
      lon: Number('114.18864188053'),
    });
    for (const stop of document.stops) {
      expect(() => validateStop(stop)).not.toThrow();
      expect(stop.geohash).toHaveLength(7);
    }
    expect(requested).toContain(`${BASE}/stop/002403`);
    expect(requested).toContain(`${BASE}/route-stop/CTB/1/inbound`);
    expect(requested).toContain(`${BASE}/route-stop/CTB/1/outbound`);
  });

  it('discovers unique stop ids from route and route-stop responses and fetches each stop once', async () => {
    const { fetch, urls, headers } = makeFetch({
      routes: fixtureRoutes,
      routeStops: fixtureRouteStops,
    });

    await crawlCtbStops({ httpOptions: { fetch } });

    const routeUrls = urls.filter((url) => url.includes('/route/CTB'));
    expect(routeUrls).toEqual([`${BASE}/route/CTB`]);

    const routeStopUrls = urls.filter((url) => url.includes('/route-stop/CTB/'));
    expect(routeStopUrls).toEqual([
      `${BASE}/route-stop/CTB/1/inbound`,
      `${BASE}/route-stop/CTB/1/outbound`,
      `${BASE}/route-stop/CTB/10/inbound`,
      `${BASE}/route-stop/CTB/10/outbound`,
      `${BASE}/route-stop/CTB/A21/inbound`,
      `${BASE}/route-stop/CTB/A21/outbound`,
    ]);

    const stopUrls = urls.filter((url) => url.includes('/stop/'));
    expect(stopUrls).toEqual([
      `${BASE}/stop/001111`,
      `${BASE}/stop/002403`,
      `${BASE}/stop/002737`,
      `${BASE}/stop/002999`,
    ]);

    expect(headers.every((h) => /^Mozilla\/5\.0 /.test(h.get('user-agent') ?? ''))).toBe(true);
  });

  it('merges duplicate stop ids from route-stop responses into one Stop with one per-stop fetch', async () => {
    const routes = [route('1'), route('1')];
    const routeStops: RouteOverrides = {
      '1': {
        inbound: [
          routeStop('1', 'I', 1, '002403'),
          routeStop('1', 'I', 2, ' 002403 '),
          routeStop('1', 'I', 3, '002737'),
        ],
        outbound: [
          routeStop('1', 'O', 1, '002737'),
          routeStop('1', 'O', 2, '002403'),
        ],
      },
    };
    const stops: Record<string, RawStop> = {
      '002403': rawStops['002403']!,
      '002737': rawStops['002737']!,
    };
    const { fetch, urls } = makeFetch({ routes, routeStops, stops });

    const output = await crawlCtbStops({ httpOptions: { fetch } });
    const document = JSON.parse(output) as { stops: Stop[] };

    expect(document.stops.map((stop) => stop.stop_id)).toEqual(['002403', '002737']);
    expect(urls.filter((url) => url.includes('/stop/'))).toEqual([
      `${BASE}/stop/002403`,
      `${BASE}/stop/002737`,
    ]);
  });

  it.each([1, 2, 4])(
    'produces deterministic bytes under out-of-order parallel workers with concurrency %i',
    async (concurrency) => {
      const { fetch: baseFetch } = makeFetch({
        routes: fixtureRoutes,
        routeStops: fixtureRouteStops,
      });
      let active = 0;
      let maxActive = 0;
      const fetchWithDelay: FetchLike = async (url, init) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          const response = await baseFetch(url, init);
          const seed = url.length % 5;
          const delay = url.endsWith('/route/CTB') ? 0 : 12 - seed * 2;
          await new Promise((resolve) => setTimeout(resolve, delay));
          return response;
        } finally {
          active -= 1;
        }
      };

      const output = await crawlCtbStops({
        httpOptions: { fetch: fetchWithDelay },
        concurrency,
      });

      expect(maxActive).toBeLessThanOrEqual(concurrency);
      if (concurrency > 1) {
        expect(maxActive).toBe(concurrency);
      }
      expect(output).toBe(
        await crawlCtbStops({
          httpOptions: { fetch: makeFetch({ routes: fixtureRoutes, routeStops: fixtureRouteStops }).fetch },
        }),
      );
    },
  );

  it('uses the shared HTTP helper for retries, backoff, timeouts, and browser-like headers', async () => {
    const { fetch: baseFetch } = makeFetch({
      routes: fixtureRoutes,
      routeStops: fixtureRouteStops,
    });
    const sleeps: number[] = [];
    const seenHeaders: Headers[] = [];
    let routeAttempts = 0;
    let stopAttempts = 0;
    const fetchImpl: FetchLike = async (url, init) => {
      seenHeaders.push(new Headers(init.headers));
      if (url === `${BASE}/route/CTB`) {
        routeAttempts += 1;
        if (routeAttempts === 1) {
          return new Response('busy', { status: 503, statusText: 'Service Unavailable' });
        }
        if (routeAttempts === 2) {
          return new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
        }
      }
      if (url === `${BASE}/stop/002403`) {
        stopAttempts += 1;
        if (stopAttempts === 1) {
          throw new Error('socket hang up');
        }
      }
      return baseFetch(url, init);
    };

    const output = await crawlCtbStops({
      httpOptions: {
        fetch: fetchImpl,
        maxRetries: 2,
        baseDelayMs: 25,
        maxDelayMs: 100,
        timeoutMs: 10,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    });

    expect(routeAttempts).toBe(3);
    expect(stopAttempts).toBe(2);
    expect(sleeps).toEqual([25, 50, 25]);
    expect(seenHeaders.length).toBeGreaterThan(0);
    for (const headers of seenHeaders) {
      expect(headers.get('user-agent')).toMatch(/^Mozilla\/5\.0 .*(Chrome|Safari)/);
      expect(headers.get('accept-language')).toContain('zh-HK');
    }
    expect(JSON.parse(output).stops).toHaveLength(4);
  });

  it('uses a preconfigured HTTP client when supplied', async () => {
    const { fetch } = makeFetch({ routes: fixtureRoutes, routeStops: fixtureRouteStops });
    const http = createHttpClient({ fetch });
    let unusedFetchCalls = 0;

    const output = await crawlCtbStops({
      http,
      httpOptions: {
        fetch: async () => {
          unusedFetchCalls += 1;
          return new Response('unexpected', { status: 500 });
        },
      },
    });

    expect(unusedFetchCalls).toBe(0);
    expect(JSON.parse(output).stops).toHaveLength(4);
  });

  it('rejects invalid concurrency before fetching', async () => {
    let calls = 0;
    const { fetch } = makeFetch({ routes: fixtureRoutes, routeStops: fixtureRouteStops });

    for (const concurrency of [0, -1, 1.5, Number.NaN]) {
      await expect(
        crawlCtbStops({
          httpOptions: {
            fetch: async (url, init) => {
              calls += 1;
              return fetch(url, init);
            },
          },
          concurrency,
        }),
      ).rejects.toThrow(RangeError);
    }
    expect(calls).toBe(0);
  });
});

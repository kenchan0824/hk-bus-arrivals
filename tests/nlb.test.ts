import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { crawlNlbStops } from '../src/operators/nlb';
import { HttpError, type FetchLike } from '../src/shared/http';
import { validateStop, type Stop } from '../src/shared/stop';

const ROUTE_LIST_URL = 'https://rt.data.gov.hk/v2/transport/nlb/route.php?action=list';

function nlbFixture(name: string): string {
  return readFileSync(new URL(`./fixtures/nlb/${name}`, import.meta.url), 'utf8');
}

function stopListUrl(routeId: string): string {
  return `https://rt.data.gov.hk/v2/transport/nlb/stop.php?action=list&routeId=${routeId}`;
}

function jsonResponse(body: unknown, status = 200, statusText = 'OK'): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  });
}

const routeListFixture = {
  routes: [
    {
      routeId: 2,
      routeNo: '1',
      routeName_c: '大澳 > 梅窩碼頭',
      routeName_s: '大澳 > 梅窝码头',
      routeName_e: 'Tai O > Mui Wo Ferry Pier',
      overnightRoute: 0,
      specialRoute: 0,
    },
    {
      routeId: 3,
      routeNo: '2',
      routeName_c: '梅窩碼頭 > 昂坪',
      routeName_s: '梅窝码头 > 昂坪',
      routeName_e: 'Mui Wo Ferry Pier > Ngong Ping',
      overnightRoute: 0,
      specialRoute: 0,
    },
  ],
};

const stopFixtures: Record<string, unknown> = {
  '2': {
    stops: [
      {
        stopId: 1,
        stopName_c: '梅窩碼頭',
        stopName_s: '梅窝码头',
        stopName_e: 'Mui Wo Ferry Pier',
        stopLocation_c: '梅窩碼頭',
        stopLocation_s: '梅窝码头',
        stopLocation_e: 'Mui Wo Ferry Pier',
        latitude: '22.26466400',
        longitude: '114.00155400',
        fare: '12.7',
        fareHoliday: '21.4',
        someDepartureObserveOnly: 0,
      },
      {
        stopId: 2,
        stopName_c: '大澳',
        stopName_s: '大澳',
        stopName_e: 'Tai O',
        stopLocation_c: '大澳',
        stopLocation_s: '大澳',
        stopLocation_e: 'Tai O',
        latitude: '22.25310000',
        longitude: '113.86820000',
        fare: '12.7',
        fareHoliday: '21.4',
        someDepartureObserveOnly: 0,
      },
    ],
  },
  '3': {
    stops: [
      {
        stopId: 3,
        stopName_c: '昂坪',
        stopName_s: '昂坪',
        stopName_e: 'Ngong Ping',
        stopLocation_c: '昂坪',
        stopLocation_s: '昂坪',
        stopLocation_e: 'Ngong Ping',
        latitude: '22.31930000',
        longitude: '114.16940000',
        fare: '10.4',
        fareHoliday: '16.0',
        someDepartureObserveOnly: 0,
      },
    ],
  },
};

function fixtureFetch(delays: Record<string, number> = {}): FetchLike {
  return async (url) => {
    const delay = delays[url];
    if (delay !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    if (url === ROUTE_LIST_URL) {
      return jsonResponse(routeListFixture);
    }
    for (const [routeId, body] of Object.entries(stopFixtures)) {
      if (url === stopListUrl(routeId)) {
        return jsonResponse(body);
      }
    }
    return new Response('not found', { status: 404, statusText: 'Not Found' });
  };
}

describe('crawlNlbStops', () => {
  it('maps recorded NLB route and stop snapshots into normalized Stops', async () => {
    const document = await crawlNlbStops({
      httpOptions: { fetch: fixtureFetch(), sleep: async () => {} },
    });

    const parsed = JSON.parse(document) as {
      schema_version: number;
      operator: string;
      stops: Stop[];
    };

    expect(Object.keys(parsed)).toEqual(['schema_version', 'operator', 'stops']);
    expect(parsed.schema_version).toBe(1);
    expect(parsed.operator).toBe('NLB');
    expect(parsed.stops).toHaveLength(3);

    const byId = new Map(parsed.stops.map((stop) => [stop.stop_id, stop]));
    expect(byId.get('1')).toEqual({
      operator: 'NLB',
      stop_id: '1',
      name_tc: '梅窩碼頭',
      name_sc: '梅窝码头',
      name_en: 'Mui Wo Ferry Pier',
      lat: 22.264664,
      lon: 114.001554,
      geohash: expect.stringMatching(/^[0123456789bcdefghjkmnpqrstuvwxyz]{7}$/),
    });
    expect(byId.get('2')).toMatchObject({
      name_tc: '大澳',
      name_sc: '大澳',
      name_en: 'Tai O',
      lat: 22.2531,
      lon: 113.8682,
    });
    expect(byId.get('3')).toEqual({
      operator: 'NLB',
      stop_id: '3',
      name_tc: '昂坪',
      name_sc: '昂坪',
      name_en: 'Ngong Ping',
      lat: 22.3193,
      lon: 114.1694,
      geohash: 'wecnvzp',
    });

    for (const stop of parsed.stops) {
      expect(() => validateStop(stop)).not.toThrow();
      expect(stop.geohash).toHaveLength(7);
    }
  });

  it('processes recorded raw NLB snapshots into stops-NLB.json', async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (url === ROUTE_LIST_URL) {
        return new Response(nlbFixture('route-list.json'), { status: 200 });
      }
      const routeIdMatch = /routeId=(\d+)$/.exec(url);
      if (routeIdMatch && (routeIdMatch[1] === '1' || routeIdMatch[1] === '2')) {
        return new Response(nlbFixture(`stop-list-${routeIdMatch[1]}.json`), { status: 200 });
      }
      return new Response('not found', { status: 404, statusText: 'Not Found' });
    };

    const document = await crawlNlbStops({
      concurrency: 2,
      httpOptions: { fetch: fetchImpl, sleep: async () => {} },
    });

    const parsed = JSON.parse(document) as {
      schema_version: number;
      operator: string;
      stops: Stop[];
    };
    expect(parsed.operator).toBe('NLB');
    expect(parsed.stops.map((stop) => stop.stop_id)).toEqual(['1', '2', '221', '222']);
    const byId = new Map(parsed.stops.map((stop) => [stop.stop_id, stop]));
    expect(byId.get('1')).toMatchObject({
      name_tc: '梅窩碼頭',
      name_sc: '梅窝码头',
      name_en: 'Mui Wo Ferry Pier',
      lat: Number('22.26466400'),
      lon: Number('114.00155400'),
    });
    expect(byId.get('221')).toMatchObject({
      name_tc: '大澳',
      name_sc: '大澳',
      name_en: 'Tai O',
      lat: Number('22.25253000'),
      lon: Number('113.86275300'),
    });
    for (const stop of parsed.stops) {
      expect(() => validateStop(stop)).not.toThrow();
      expect(stop.geohash).toHaveLength(7);
    }
  });

  it('merges duplicate Stop IDs deterministically with first non-blank values winning', async () => {
    const routeList = {
      routes: [{ routeId: 10 }, { routeId: 2 }],
    };
    const stopLists: Record<string, unknown> = {
      '2': {
        stops: [
          {
            stopId: 7,
            stopName_c: '   ',
            stopName_s: '第一站',
            stopName_e: 'First Stop',
            latitude: '22.30000000',
            longitude: '114.10000000',
          },
        ],
      },
      '10': {
        stops: [
          {
            stopId: 7,
            stopName_c: '第一站',
            stopName_s: ' ',
            stopName_e: 'Later Stop',
            latitude: '22.31000000',
            longitude: '114.11000000',
          },
          {
            stopId: 8,
            stopName_c: '第二站',
            stopName_s: '第二站',
            stopName_e: 'Second Stop',
            latitude: '22.32000000',
            longitude: '114.12000000',
          },
        ],
      },
    };
    const requestedStopUrls: string[] = [];
    const makeFetch = (routes: unknown[]): FetchLike => async (url) => {
      if (url === ROUTE_LIST_URL) return jsonResponse({ routes });
      requestedStopUrls.push(url);
      const routeId = /routeId=(\d+)$/.exec(url)?.[1] ?? '';
      const body = stopLists[routeId];
      if (body !== undefined) return jsonResponse(body);
      return new Response('not found', { status: 404, statusText: 'Not Found' });
    };

    const first = await crawlNlbStops({
      httpOptions: { fetch: makeFetch(routeList.routes), sleep: async () => {} },
    });
    const reversed = await crawlNlbStops({
      httpOptions: {
        fetch: makeFetch([...routeList.routes].reverse()),
        sleep: async () => {},
      },
    });

    expect(reversed).toBe(first);
    expect(requestedStopUrls.slice(0, 2)).toEqual([
      stopListUrl('2'),
      stopListUrl('10'),
    ]);

    const parsed = JSON.parse(first) as { stops: Stop[] };
    expect(parsed.stops).toHaveLength(2);
    expect(parsed.stops[0]).toEqual({
      operator: 'NLB',
      stop_id: '7',
      name_tc: '第一站',
      name_sc: '第一站',
      name_en: 'First Stop',
      lat: 22.3,
      lon: 114.1,
      geohash: 'wecnu7t',
    });
    expect(parsed.stops[1]).toMatchObject({
      stop_id: '8',
      name_tc: '第二站',
      name_sc: '第二站',
      name_en: 'Second Stop',
    });
  });

  it('uses the bounded worker pool with configurable concurrency and deterministic output', async () => {
    const routeIds = [11, 2, 3, 10];
    const delaysByRoute: Record<string, number> = { 2: 5, 3: 20, 10: 1, 11: 30 };
    const stopsFor = (id: number) => ({
      stops: [
        {
          stopId: id * 10,
          stopName_c: `站${id}`,
          stopName_s: `站${id}`,
          stopName_e: `Stop ${id}`,
          latitude: '22.31930000',
          longitude: '114.16940000',
        },
      ],
    });

    async function runCrawl(
      concurrency: number,
      routeOrder: number[],
      delays: Record<string, number>,
    ): Promise<{ document: string; maxActive: number }> {
      let active = 0;
      let maxActive = 0;
      const fetchImpl: FetchLike = async (url) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        try {
          if (url === ROUTE_LIST_URL) {
            await new Promise((resolve) => setTimeout(resolve, 5));
            return jsonResponse({ routes: routeOrder.map((routeId) => ({ routeId })) });
          }
          const routeId = /routeId=(\d+)$/.exec(url)?.[1];
          if (routeId === undefined) {
            return new Response('not found', { status: 404, statusText: 'Not Found' });
          }
          await new Promise((resolve) => setTimeout(resolve, delays[routeId] ?? 1));
          return jsonResponse(stopsFor(Number(routeId)));
        } finally {
          active -= 1;
        }
      };

      const document = await crawlNlbStops({
        concurrency,
        httpOptions: { fetch: fetchImpl, sleep: async () => {} },
      });
      return { document, maxActive };
    }

    const sequential = await runCrawl(1, routeIds, delaysByRoute);
    const parallel = await runCrawl(3, [...routeIds].reverse(), delaysByRoute);

    expect(sequential.maxActive).toBe(1);
    expect(parallel.maxActive).toBe(3);
    expect(parallel.document).toBe(sequential.document);

    const parsed = JSON.parse(sequential.document) as {
      schema_version: number;
      operator: string;
      stops: Stop[];
    };
    expect(Object.keys(parsed)).toEqual(['schema_version', 'operator', 'stops']);
    expect(parsed.stops.map((stop) => stop.stop_id)).toEqual(['100', '110', '20', '30']);
    expect(sequential.document.endsWith('\n')).toBe(true);
    for (const stop of parsed.stops) {
      expect(validateStop(stop)).toEqual(stop);
      expect(Object.keys(stop)).toEqual([
        'operator',
        'stop_id',
        'name_tc',
        'name_sc',
        'name_en',
        'lat',
        'lon',
        'geohash',
      ]);
    }
  });

  it('retries with exponential backoff and sends a browser-like User-Agent', async () => {
    const sleeps: number[] = [];
    const seenHeaders: Headers[] = [];
    let stopCalls = 0;
    const fetchImpl: FetchLike = async (url, init) => {
      seenHeaders.push(new Headers(init.headers));
      if (url === ROUTE_LIST_URL) {
        return jsonResponse({ routes: [{ routeId: 2 }] });
      }
      if (url === stopListUrl('2')) {
        stopCalls += 1;
        if (stopCalls === 1) {
          return new Response('busy', { status: 503, statusText: 'Service Unavailable' });
        }
        if (stopCalls === 2) {
          throw new Error('socket hang up');
        }
        return jsonResponse(stopFixtures['2']);
      }
      return new Response('not found', { status: 404, statusText: 'Not Found' });
    };

    const document = await crawlNlbStops({
      httpOptions: {
        fetch: fetchImpl,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        maxRetries: 3,
        baseDelayMs: 100,
        maxDelayMs: 1_000,
        timeoutMs: 500,
      },
    });

    expect(stopCalls).toBe(3);
    expect(sleeps).toEqual([100, 200]);
    expect(seenHeaders).toHaveLength(4);
    for (const headers of seenHeaders) {
      expect(headers.get('user-agent')).toMatch(/^Mozilla\/5\.0 .*Chrome/);
      expect(headers.get('accept')).toContain('application/json');
    }
    expect((JSON.parse(document) as { stops: Stop[] }).stops).toHaveLength(2);
  });

  it('aborts and times out hung requests through the shared HTTP helper', async () => {
    let aborted = false;
    const fetchImpl: FetchLike = (url, init) => {
      if (url === ROUTE_LIST_URL) {
        return Promise.resolve(jsonResponse({ routes: [{ routeId: 2 }] }));
      }
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      });
    };

    const error = await crawlNlbStops({
      httpOptions: {
        fetch: fetchImpl,
        sleep: async () => {},
        maxRetries: 0,
        timeoutMs: 10,
      },
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpError);
    expect((error as Error).message).toContain('timed out after 10ms');
    expect(aborted).toBe(true);
  });

  it('rejects invalid concurrency before making requests', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return jsonResponse({ routes: [] });
    };

    for (const concurrency of [0, -2, 1.5, Number.NaN]) {
      await expect(
        crawlNlbStops({ concurrency, httpOptions: { fetch: fetchImpl } }),
      ).rejects.toThrow(RangeError);
    }
    expect(calls).toBe(0);
  });
});

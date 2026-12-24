import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { crawlKmbStops } from '../src/operators/kmb';
import { StopValidationError, validateStop } from '../src/shared/stop';
import type { FetchLike, HttpClient } from '../src/shared/http';

const KMB_STOP_URL = 'https://data.etabus.gov.hk/v1/transport/kmb/stop';

function kmbFixture(name: string): string {
  return readFileSync(new URL(`./fixtures/kmb/${name}`, import.meta.url), 'utf8');
}

interface RawKmbStop {
  stop?: string;
  name_en?: string;
  name_tc?: string;
  name_sc?: string;
  lat?: string | number;
  long?: string | number;
}

function makeKmbPayload(data: readonly RawKmbStop[]): string {
  return JSON.stringify({
    type: 'StopList',
    version: '1.0',
    generated_timestamp: '2026-12-24T01:24:26+08:00',
    data,
  });
}

// Reconstructed from recorded KMB `/stop` response shape. Includes string and
// numeric coordinates, a duplicate stop ID with blank fields, and a Stop with
// only one language name.
const RAW_KMB_STOPS: RawKmbStop[] = [
  {
    stop: '18492910339410B1',
    name_en: 'CHUK YUEN ESTATE BUS TERMINUS',
    name_tc: '竹園邨總站',
    name_sc: '竹园邨总站',
    lat: '22.345415',
    long: '114.192640',
  },
  {
    stop: 'KMB-DUP',
    name_en: 'Central',
    name_tc: '',
    name_sc: '  ',
    lat: '22.3193',
    long: '114.1694',
  },
  {
    stop: 'KMB-DUP',
    name_en: 'Ignored Later English',
    name_tc: '中環',
    name_sc: '中环',
    lat: '22.3193',
    long: '114.1694',
  },
  {
    stop: 'KMB-FALLBACK-TC',
    name_tc: '旺角',
    lat: '22.3193',
    long: '114.1694',
  },
  {
    stop: 'KMB-NUMERIC',
    name_en: 'Admiralty',
    name_tc: '金鐘',
    name_sc: '金钟',
    lat: 22.2783,
    long: 114.1747,
  },
];

const EXPECTED_KMB_DOCUMENT = `{
  "schema_version": 1,
  "operator": "KMB",
  "stops": [
    {
      "operator": "KMB",
      "stop_id": "18492910339410B1",
      "name_tc": "竹園邨總站",
      "name_sc": "竹园邨总站",
      "name_en": "CHUK YUEN ESTATE BUS TERMINUS",
      "lat": 22.345415,
      "lon": 114.19264,
      "geohash": "wecpneb"
    },
    {
      "operator": "KMB",
      "stop_id": "KMB-DUP",
      "name_tc": "中環",
      "name_sc": "中环",
      "name_en": "Central",
      "lat": 22.3193,
      "lon": 114.1694,
      "geohash": "wecnvzp"
    },
    {
      "operator": "KMB",
      "stop_id": "KMB-FALLBACK-TC",
      "name_tc": "旺角",
      "name_sc": "旺角",
      "name_en": "旺角",
      "lat": 22.3193,
      "lon": 114.1694,
      "geohash": "wecnvzp"
    },
    {
      "operator": "KMB",
      "stop_id": "KMB-NUMERIC",
      "name_tc": "金鐘",
      "name_sc": "金钟",
      "name_en": "Admiralty",
      "lat": 22.2783,
      "lon": 114.1747,
      "geohash": "wecnwpe"
    }
  ]
}
`;

function jsonResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('crawlKmbStops', () => {
  it('normalizes a recorded raw KMB /stop snapshot into stops-KMB.json', async () => {
    const rawSnapshot = kmbFixture('stop.json');
    const fetchImpl: FetchLike = async () => jsonResponse(rawSnapshot);

    const document = await crawlKmbStops({
      httpOptions: { fetch: fetchImpl, sleep: async () => {} },
    });

    const parsed = JSON.parse(document) as {
      operator: string;
      stops: Array<{
        operator: string;
        stop_id: string;
        name_tc: string;
        name_sc: string;
        name_en: string;
        lat: number;
        lon: number;
        geohash: string;
      }>;
    };
    expect(parsed.operator).toBe('KMB');
    expect(parsed.stops.map((stop) => stop.stop_id)).toEqual([
      '18492910339410B1',
      '9ED7E93749ABAE67',
    ]);
    expect(parsed.stops[0]).toMatchObject({
      operator: 'KMB',
      stop_id: '18492910339410B1',
      name_tc: '竹園邨總站',
      name_sc: '竹园邨总站',
      name_en: 'CHUK YUEN ESTATE BUS TERMINUS',
      lat: 22.345415,
      lon: 114.19264,
    });
    expect(parsed.stops[1]).toMatchObject({
      operator: 'KMB',
      stop_id: '9ED7E93749ABAE67',
      name_tc: '竹園南邨榮園樓',
      name_sc: '竹园南邨荣园楼',
      name_en: 'WING YUEN HOUSE, CHUK YUEN SOUTH ESTATE',
      lat: 22.345076,
      lon: 114.190023,
    });
    for (const stop of parsed.stops) {
      expect(() => validateStop(stop)).not.toThrow();
      expect(stop.geohash).toHaveLength(7);
    }
  });

  it('normalizes KMB records with duplicates and language fallback, and serializes stops-KMB.json', async () => {
    const http: HttpClient = {
      async getText() {
        return makeKmbPayload(RAW_KMB_STOPS);
      },
      async getJson<T>() {
        return JSON.parse(makeKmbPayload(RAW_KMB_STOPS)) as T;
      },
    };

    const document = await crawlKmbStops({ http });

    expect(document).toBe(EXPECTED_KMB_DOCUMENT);
    const parsed = JSON.parse(document) as {
      operator: string;
      stops: Array<{ operator: string; stop_id: string; geohash: string }>;
    };
    expect(parsed.operator).toBe('KMB');
    expect(parsed.stops.map((stop) => stop.stop_id)).toEqual([
      '18492910339410B1',
      'KMB-DUP',
      'KMB-FALLBACK-TC',
      'KMB-NUMERIC',
    ]);
    expect(new Set(parsed.stops.map((stop) => stop.stop_id)).size).toBe(parsed.stops.length);
  });

  it('uses only the bulk KMB /stop endpoint', async () => {
    const requestedUrls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      requestedUrls.push(url);
      return jsonResponse(makeKmbPayload(RAW_KMB_STOPS));
    };

    await crawlKmbStops({ httpOptions: { fetch: fetchImpl } });

    expect(requestedUrls).toEqual([KMB_STOP_URL]);
  });

  it('produces identical bytes when raw records are reordered', async () => {
    const uniqueStops = RAW_KMB_STOPS.filter((record) => record.stop !== 'KMB-DUP');
    const forward = await crawlKmbStops({
      httpOptions: {
        fetch: async () => jsonResponse(makeKmbPayload(uniqueStops)),
      },
    });
    const reversed = await crawlKmbStops({
      httpOptions: {
        fetch: async () => jsonResponse(makeKmbPayload([...uniqueStops].reverse())),
      },
    });

    expect(reversed).toBe(forward);
  });

  it('fetches with browser headers, retries transient failures, and honors timeout options', async () => {
    const sleeps: number[] = [];
    let calls = 0;
    let seenHeaders: Headers | undefined;
    const fetchImpl: FetchLike = async (_url, init) => {
      calls += 1;
      seenHeaders = new Headers(init.headers);
      if (calls === 1) {
        return jsonResponse('unavailable', 503);
      }
      return jsonResponse(makeKmbPayload(RAW_KMB_STOPS));
    };

    const document = await crawlKmbStops({
      httpOptions: {
        fetch: fetchImpl,
        maxRetries: 2,
        baseDelayMs: 50,
        timeoutMs: 1000,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    });

    expect(document).toBe(EXPECTED_KMB_DOCUMENT);
    expect(calls).toBe(2);
    expect(sleeps).toEqual([50]);
    expect(seenHeaders?.get('user-agent')).toMatch(/^Mozilla\/5\.0 .*(Chrome|Safari)/);
  });

  it('aborts a hanging request after the configured timeout', async () => {
    let aborted = false;
    const fetchImpl: FetchLike = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      });

    await expect(
      crawlKmbStops({
        httpOptions: {
          fetch: fetchImpl,
          maxRetries: 0,
          timeoutMs: 10,
          sleep: async () => {},
        },
      }),
    ).rejects.toThrow(/timed out after 10ms/);
    expect(aborted).toBe(true);
  });

  it('fills duplicate Stop coordinates from a later finite record', async () => {
    const fetchImpl: FetchLike = async () =>
      jsonResponse(
        makeKmbPayload([
          {
            stop: 'KMB-DUP-COORD',
            name_en: 'Central',
            lat: 'not-a-number',
            long: '114.1694',
          },
          {
            stop: 'KMB-DUP-COORD',
            name_tc: '中環',
            name_sc: '中环',
            lat: '22.3193',
            long: '114.1694',
          },
        ]),
      );

    const document = await crawlKmbStops({ httpOptions: { fetch: fetchImpl } });
    const parsed = JSON.parse(document) as {
      stops: Array<{
        stop_id: string;
        name_tc: string;
        name_sc: string;
        name_en: string;
        lat: number;
        lon: number;
        geohash: string;
      }>;
    };

    expect(parsed.stops).toHaveLength(1);
    expect(parsed.stops[0]).toMatchObject({
      stop_id: 'KMB-DUP-COORD',
      name_tc: '中環',
      name_sc: '中环',
      name_en: 'Central',
      lat: 22.3193,
      lon: 114.1694,
    });
    expect(() => validateStop(parsed.stops[0])).not.toThrow();
  });

  it('rejects invalid Stop data', async () => {
    const fetchImpl: FetchLike = async () =>
      jsonResponse(
        makeKmbPayload([
          {
            stop: 'KMB-BAD',
            name_en: 'Broken',
            lat: 'not-a-number',
            long: '114.1694',
          },
        ]),
      );

    await expect(crawlKmbStops({ httpOptions: { fetch: fetchImpl } })).rejects.toBeInstanceOf(
      StopValidationError,
    );
  });
});

import { describe, expect, it } from 'vitest';
import {
  HttpError,
  createHttpClient,
  type FetchLike,
} from '../src/shared/http';

const url = 'https://example.test/data';

describe('createHttpClient', () => {
  it('fetches text with browser-like default headers', async () => {
    let seenUrl: string | undefined;
    let seenInit: RequestInit | undefined;
    const fetchImpl: FetchLike = async (requestUrl, init) => {
      seenUrl = requestUrl;
      seenInit = init;
      return new Response('hello', { status: 200 });
    };

    const client = createHttpClient({ fetch: fetchImpl });

    await expect(client.getText(url)).resolves.toBe('hello');
    expect(seenUrl).toBe(url);

    const headers = new Headers(seenInit?.headers);
    expect(headers.get('user-agent')).toMatch(/^Mozilla\/5\.0 .*(Chrome|Safari)/);
    expect(headers.get('accept')).toContain('application/json');
    expect(seenInit?.signal).toBeInstanceOf(AbortSignal);
  });

  it('parses JSON responses', async () => {
    const fetchImpl: FetchLike = async () =>
      new Response('{"operator":"KMB","stops":2}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    const client = createHttpClient({ fetch: fetchImpl });

    await expect(client.getJson<{ operator: string; stops: number }>(url)).resolves.toEqual({
      operator: 'KMB',
      stops: 2,
    });
  });

  it('retries retryable failures with exponential backoff and then succeeds', async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      if (calls === 1) throw new Error('socket hang up');
      if (calls === 2) return new Response('busy', { status: 503 });
      return new Response('recovered', { status: 200 });
    };

    const client = createHttpClient({
      fetch: fetchImpl,
      maxRetries: 2,
      baseDelayMs: 100,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    await expect(client.getText(url)).resolves.toBe('recovered');
    expect(calls).toBe(3);
    expect(sleeps).toEqual([100, 200]);
  });

  it('does not retry non-retryable client errors', async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return new Response('missing', { status: 404, statusText: 'Not Found' });
    };

    const client = createHttpClient({
      fetch: fetchImpl,
      maxRetries: 3,
      baseDelayMs: 100,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    const error = await client.getText(url).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ url, status: 404, attempts: 1, retryable: false });
    expect((error as Error).message).toContain('HTTP 404 Not Found');
    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('reports exhausted retries cleanly for repeated HTTP failures', async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      return new Response('unavailable', { status: 503, statusText: 'Service Unavailable' });
    };

    const client = createHttpClient({
      fetch: fetchImpl,
      maxRetries: 2,
      baseDelayMs: 50,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    const error = await client.getText(url).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ url, status: 503, attempts: 3, retryable: true });
    expect((error as Error).message).toContain('3 attempt');
    expect((error as Error).message).toContain('HTTP 503 Service Unavailable');
    expect(calls).toBe(3);
    expect(sleeps).toEqual([50, 100]);
  });

  it('reports exhausted network retries with the last failure', async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      throw new Error('socket hang up');
    };

    const client = createHttpClient({
      fetch: fetchImpl,
      maxRetries: 1,
      baseDelayMs: 10,
      sleep: async () => {},
    });

    const error = await client.getText(url).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ url, attempts: 2 });
    expect((error as Error).message).toContain('socket hang up');
    expect(calls).toBe(2);
  });

  it('aborts and times out a hanging request', async () => {
    let aborted = false;
    const fetchImpl: FetchLike = (_requestUrl, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        });
      });

    const client = createHttpClient({
      fetch: fetchImpl,
      maxRetries: 0,
      timeoutMs: 10,
      sleep: async () => {},
    });

    const error = await client.getText(url).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ url, attempts: 1 });
    expect((error as Error).message).toContain('timed out after 10ms');
    expect(aborted).toBe(true);
  });

  it('retries after a timeout and returns the recovered response', async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const fetchImpl: FetchLike = (_requestUrl, init) => {
      calls += 1;
      if (calls === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return Promise.resolve(new Response('recovered', { status: 200 }));
    };

    const client = createHttpClient({
      fetch: fetchImpl,
      maxRetries: 1,
      baseDelayMs: 25,
      timeoutMs: 10,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    await expect(client.getText(url)).resolves.toBe('recovered');
    expect(calls).toBe(2);
    expect(sleeps).toEqual([25]);
  });
});

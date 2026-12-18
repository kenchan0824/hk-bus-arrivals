// Tests for the HTTP client (headers, retry/backoff rules) and the
// mapWithConcurrency bounded-parallelism helper.

import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpClient, mapWithConcurrency } from "../../src/crawler/http";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createHttpClient", () => {
  it("returns parsed JSON and sends JSON Accept and browser User-Agent headers", async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers.Accept).toBe("application/json");
      expect(headers["User-Agent"]).toMatch(/^Mozilla\/5\.0/);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const client = createHttpClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: async () => {},
    });

    await expect(client.getJson("https://example.test/x")).resolves.toEqual({ ok: true });
  });

  it("retries HTTP 500 then succeeds with 250ms first backoff", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("err", { status: 500 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    const sleep = vi.fn(async () => {});
    const client = createHttpClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep,
    });

    await expect(client.getJson("https://example.test/retry")).resolves.toEqual({ ok: 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(250);
  });

  it("retries HTTP 403 and honors Retry-After", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response("blocked", { status: 403, headers: { "Retry-After": "2" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    const sleep = vi.fn(async (_ms: number) => {});
    const client = createHttpClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep,
    });

    await expect(client.getJson("https://example.test/forbidden")).resolves.toEqual({ ok: 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("retries HTTP 403 with longer backoff and reports the response body", async () => {
    const fetchImpl = vi.fn(async () => new Response("blocked by waf", { status: 403 }));
    const sleep = vi.fn(async (_ms: number) => {});
    const client = createHttpClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      maxRetries: 1,
      sleep,
    });

    await expect(client.getJson("https://example.test/forbidden")).rejects.toThrow(
      "HTTP 403 for https://example.test/forbidden: blocked by waf",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(5000);
  });

  it("paces request starts when minIntervalMs is set", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1000);
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const sleep = vi.fn(async (_ms: number) => {});
    const client = createHttpClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      minIntervalMs: 100,
      sleep,
    });

    await Promise.all([
      client.getJson("https://example.test/1"),
      client.getJson("https://example.test/2"),
      client.getJson("https://example.test/3"),
    ]);

    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([100, 200]);
  });

  it("does not retry HTTP 404", async () => {
    const fetchImpl = vi.fn(async () => new Response("missing", { status: 404 }));
    const sleep = vi.fn(async () => {});
    const client = createHttpClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep,
    });

    await expect(client.getJson("https://example.test/missing")).rejects.toThrow(/HTTP 404/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("throws after retries are exhausted on HTTP 503", async () => {
    const fetchImpl = vi.fn(async () => new Response("down", { status: 503 }));
    const sleep = vi.fn(async () => {});
    const client = createHttpClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      maxRetries: 2,
      sleep,
    });

    await expect(client.getJson("https://example.test/down")).rejects.toThrow(/HTTP 503/);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("retries when reading the response body fails", async () => {
    const timeoutError = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => {
          throw timeoutError;
        },
      })
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    const sleep = vi.fn(async () => {});
    const client = createHttpClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep,
    });

    await expect(client.getJson("https://example.test/body-timeout")).resolves.toEqual({ ok: 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(250);
  });

  it("includes the URL when a body-read timeout is exhausted", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
    }));
    const client = createHttpClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      maxRetries: 0,
      sleep: async () => {},
    });

    await expect(client.getJson("https://example.test/slow")).rejects.toThrow(
      "The operation was aborted due to timeout for https://example.test/slow",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries network errors and rejects after exhaustion", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("network down");
    });
    const sleep = vi.fn(async (_ms: number) => {});
    const client = createHttpClient({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      maxRetries: 2,
      sleep,
    });

    await expect(client.getJson("https://example.test/net")).rejects.toThrow("network down");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([250, 500]);
  });
});

describe("mapWithConcurrency", () => {
  it("returns results in input order and never exceeds the limit", async () => {
    let active = 0;
    let maxActive = 0;
    const results = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (item) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return item * 10;
    });

    expect(results).toEqual([10, 20, 30, 40, 50]);
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(maxActive).toBe(2);
  });

  it("rejects for a limit below 1", async () => {
    await expect(mapWithConcurrency([1], 0, async (x) => x)).rejects.toBeInstanceOf(RangeError);
  });
});

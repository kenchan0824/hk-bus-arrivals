// HTTP client for operator API requests, with retries on transient failures
// (network errors, timeouts, 403 rate limits, 429, 5xx), optional request
// pacing, and a browser-like User-Agent (KMB returns 403 without one). Also
// exports mapWithConcurrency, the bounded parallelism helper used both for
// requests within an adapter and for running operator adapters in parallel.

export interface HttpClientOptions {
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  timeoutMs?: number;
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface HttpClient {
  getJson<T>(url: string): Promise<T>;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRIES = 3;
const BASE_DELAY_MS = 250;
const FORBIDDEN_BASE_DELAY_MS = 5_000;
const MAX_DELAY_MS = 30_000;
const MAX_RETRY_AFTER_MS = 60_000;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryAfterMs(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const seconds = Number(value);
  if (Number.isFinite(seconds)) {
    return Math.min(Math.max(0, seconds * 1000), MAX_RETRY_AFTER_MS);
  }
  const date = Date.parse(value);
  if (!Number.isNaN(date)) {
    return Math.min(Math.max(0, date - Date.now()), MAX_RETRY_AFTER_MS);
  }
  return null;
}

function retryDelay(attempt: number, status?: number, retryAfter?: string | null): number {
  const fromHeader = retryAfterMs(retryAfter ?? null);
  if (fromHeader !== null) {
    return fromHeader;
  }
  const base = status === 403 ? FORBIDDEN_BASE_DELAY_MS : BASE_DELAY_MS;
  return Math.min(base * 2 ** attempt, MAX_DELAY_MS);
}

function isRetryableStatus(status: number): boolean {
  return status === 403 || status === 429 || (status >= 500 && status <= 599);
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const minIntervalMs = options.minIntervalMs ?? 0;
  const sleep = options.sleep ?? defaultSleep;
  let nextRequestAt = 0;

  return {
    async getJson<T>(url: string): Promise<T> {
      const headers = {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; ArrivalsStopCrawler/1.0)",
      };

      for (let attempt = 0; ; attempt += 1) {
        if (minIntervalMs > 0) {
          const now = Date.now();
          const wait = Math.max(0, nextRequestAt - now);
          nextRequestAt = Math.max(now, nextRequestAt) + minIntervalMs;
          if (wait > 0) {
            await sleep(wait);
          }
        }

        let response: Response;
        try {
          response = await fetchImpl(url, {
            headers,
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (response.ok) {
            return (await response.json()) as T;
          }
        } catch (error) {
          if (attempt < maxRetries) {
            await sleep(retryDelay(attempt));
            continue;
          }
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`${message} for ${url}`, { cause: error });
        }

        if (isRetryableStatus(response.status) && attempt < maxRetries) {
          await sleep(retryDelay(attempt, response.status, response.headers.get("retry-after")));
          continue;
        }

        const body = await response.text().catch(() => "");
        const detail = body.replace(/\s+/g, " ").trim().slice(0, 200);
        throw new Error(`HTTP ${response.status} for ${url}${detail ? `: ${detail}` : ""}`);
      }
    },
  };
}

export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(`Concurrency limit must be a positive integer: ${limit}`);
  }

  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (true) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await fn(items[index], index);
    }
  }

  const workerCount = Math.min(limit, items.length);
  const workers = Array.from({ length: workerCount }, () => worker());
  await Promise.all(workers);
  return results;
}

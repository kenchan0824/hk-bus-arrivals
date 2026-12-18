// HTTP client for operator API requests, with retries on transient failures
// (network errors, timeouts, 429, 5xx) and a browser-like User-Agent (KMB
// returns 403 without one). Also exports mapWithConcurrency, the bounded
// parallelism helper used both for requests within an adapter and for
// running operator adapters in parallel.

export interface HttpClientOptions {
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface HttpClient {
  getJson<T>(url: string): Promise<T>;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RETRIES = 3;
const BASE_DELAY_MS = 250;
const MAX_DELAY_MS = 4_000;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryDelay(attempt: number): number {
  return Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const sleep = options.sleep ?? defaultSleep;

  return {
    async getJson<T>(url: string): Promise<T> {
      const headers = {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; ArrivalsStopCrawler/1.0)",
      };

      for (let attempt = 0; ; attempt += 1) {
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
          await sleep(retryDelay(attempt));
          continue;
        }

        throw new Error(`HTTP ${response.status} for ${url}`);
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

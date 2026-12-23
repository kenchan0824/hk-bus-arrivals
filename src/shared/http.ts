export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export type Sleep = (ms: number) => Promise<void>;

export interface HttpClientOptions {
  fetch?: FetchLike;
  /** Number of retries after the first attempt. Defaults to 3. */
  maxRetries?: number;
  /** Initial backoff delay in milliseconds. Doubles after each failure. Defaults to 250. */
  baseDelayMs?: number;
  /** Upper bound for a single backoff delay. Defaults to 5000. */
  maxDelayMs?: number;
  /** Per-attempt timeout covering the response body. Defaults to 10000ms. */
  timeoutMs?: number;
  userAgent?: string;
  sleep?: Sleep;
}

export interface HttpErrorOptions {
  url: string;
  status?: number;
  attempts: number;
  retryable: boolean;
  cause?: unknown;
}

export class HttpError extends Error {
  readonly url: string;
  readonly status: number | undefined;
  readonly attempts: number;
  readonly retryable: boolean;

  constructor(message: string, options: HttpErrorOptions) {
    super(message, { cause: options.cause });
    this.name = 'HttpError';
    this.url = options.url;
    this.status = options.status;
    this.attempts = options.attempts;
    this.retryable = options.retryable;
  }
}

export interface HttpClient {
  getText(url: string): Promise<string>;
  getJson<T>(url: string): Promise<T>;
}

interface AttemptResult {
  ok: boolean;
  status: number;
  statusText: string;
  body: string;
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer, got ${value}`);
  }
}

function assertNonNegativeFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number, got ${value}`);
  }
}

async function performAttempt(
  fetchImpl: FetchLike,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<AttemptResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Request to ${url} timed out after ${timeoutMs}ms`));
      controller.abort();
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      (async () => {
        const response = await fetchImpl(url, { headers, signal: controller.signal });
        const body = await response.text();
        return {
          ok: response.ok,
          status: response.status,
          statusText: response.statusText,
          body,
        };
      })(),
      timeoutPromise,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const fetchImpl: FetchLike =
    options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const maxRetries = options.maxRetries ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 250;
  const maxDelayMs = options.maxDelayMs ?? 5_000;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const userAgent = options.userAgent ?? BROWSER_USER_AGENT;
  const sleep: Sleep =
    options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  assertNonNegativeInteger(maxRetries, 'maxRetries');
  assertNonNegativeFinite(baseDelayMs, 'baseDelayMs');
  assertNonNegativeFinite(maxDelayMs, 'maxDelayMs');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(`timeoutMs must be a positive finite number, got ${timeoutMs}`);
  }
  if (userAgent.trim() === '') {
    throw new RangeError('userAgent must not be blank');
  }

  const headers: Record<string, string> = {
    'User-Agent': userAgent,
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-HK,zh;q=0.9,en;q=0.8',
  };
  const totalAttempts = maxRetries + 1;

  async function getText(url: string): Promise<string> {
    let lastFailure: HttpError | undefined;

    for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
      let failure: HttpError;

      try {
        const result = await performAttempt(fetchImpl, url, headers, timeoutMs);

        if (result.ok) {
          return result.body;
        }

        const retryable = isRetryableStatus(result.status);
        const statusLabel = result.statusText
          ? `${result.status} ${result.statusText}`
          : String(result.status);
        failure = new HttpError(`Request to ${url} failed with HTTP ${statusLabel}`, {
          url,
          status: result.status,
          attempts: attempt,
          retryable,
        });

        if (!retryable) {
          throw failure;
        }
      } catch (caught) {
        if (caught instanceof HttpError) {
          throw caught;
        }

        failure = new HttpError(
          `Request to ${url} failed: ${errorMessage(caught)}`,
          {
            url,
            attempts: attempt,
            retryable: true,
            cause: caught,
          },
        );
      }

      lastFailure = failure;

      if (attempt < totalAttempts) {
        const delay = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs);
        await sleep(delay);
      }
    }

    throw new HttpError(
      `Request to ${url} exhausted ${totalAttempts} attempt(s): ${
        lastFailure?.message ?? 'unknown error'
      }`,
      {
        url,
        status: lastFailure?.status,
        attempts: totalAttempts,
        retryable: lastFailure?.retryable ?? true,
        cause: lastFailure?.cause ?? lastFailure,
      },
    );
  }

  async function getJson<T>(url: string): Promise<T> {
    const text = await getText(url);
    return JSON.parse(text) as T;
  }

  return { getText, getJson };
}

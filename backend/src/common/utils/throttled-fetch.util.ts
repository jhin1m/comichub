/**
 * Shared HTTP helpers for import adapters and scripts.
 *
 * Promoted from src/scripts/import-utils.ts so module-level adapters
 * (under src/modules/) don't import from /scripts/.
 *
 * Provides:
 *   throttledFetch(url, opts) — single inflight pacing + optional proxy + timeout
 *   apiFetch<T>(base, path, opts) — throttledFetch + JSON parse + status check
 *   withRetry(fn, opts) — exponential backoff on transient errors
 *   isRetryable(err) — 5xx, 408, 429, 403, common network errors
 *   sleep(ms)
 */

const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

export type ThrottleOpts = {
  throttleMs?: number;
  jitter?: [number, number];
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer | URLSearchParams;
  fetchTimeoutMs?: number;
};

let lastReq = 0;

function resolveThrottleMs(opts?: ThrottleOpts): number {
  if (opts?.jitter) {
    const [min, max] = opts.jitter;
    return Math.floor(Math.random() * (max - min) + min);
  }
  return opts?.throttleMs ?? 250;
}

async function resolveFetchFn(): Promise<typeof fetch> {
  if (process.env.USE_PROXY === '1')
    return (await import('./proxy-fetch.util.js')).proxyFetch;
  return fetch;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function throttledFetch(
  url: string,
  opts?: ThrottleOpts,
): Promise<Response> {
  const ms = resolveThrottleMs(opts);
  const elapsed = Date.now() - lastReq;
  if (elapsed < ms) await sleep(ms - elapsed);
  lastReq = Date.now();
  const fetchFn = await resolveFetchFn();
  const signal = AbortSignal.timeout(
    opts?.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
  );
  return fetchFn(url, {
    method: opts?.method,
    headers: opts?.headers,
    body: opts?.body as any,
    signal,
  });
}

export async function apiFetch<T>(
  base: string,
  path: string,
  opts?: ThrottleOpts,
): Promise<T> {
  const res = await throttledFetch(`${base}${path}`, opts);
  if (!res.ok) throw new Error(`API ${res.status}: ${path}`);
  return res.json() as Promise<T>;
}

// Classify errors as retryable (transient) vs fatal. Transient: 5xx incl.
// Cloudflare 521-524, 408, 429, plus common network errors / aborts.
// 403 included so adapters that auto-refresh stale signing/CSRF state get
// a retry-pass after they clear the cache.
export function isRetryable(err: Error): boolean {
  const msg = err?.message || '';
  const m = msg.match(/^API (\d{3}):/);
  if (m) {
    const s = parseInt(m[1], 10);
    return s >= 500 || s === 408 || s === 429 || s === 403;
  }
  return /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|aborted|timeout|socket hang up/i.test(
    msg,
  );
}

export interface RetryOpts {
  max: number;
  backoffSec: number[];
  label: string;
  onAttempt?: (attempt: number, err: Error) => void;
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: RetryOpts,
): Promise<T> {
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt <= opts.max; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastErr = err;
      if (!isRetryable(err)) throw err;
      if (attempt >= opts.max) break;
      const delaySec =
        opts.backoffSec[attempt] ??
        opts.backoffSec[opts.backoffSec.length - 1] ??
        5;
      opts.onAttempt?.(attempt + 1, err);
      console.warn(
        `  ${opts.label} attempt ${attempt + 1}/${opts.max + 1} FAIL: ${err.message}. Retry in ${delaySec}s...`,
      );
      await sleep(delaySec * 1000);
    }
  }
  throw lastErr!;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly kind: 'network' | 'timeout' | 'http' | 'shape',
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

const TIMEOUT_MS = 15_000;
const RETRIES = 2;

/**
 * Single JSON entry point for every external API: timeout, retry with
 * backoff on 429/5xx/network, typed errors. Callers add a shape guard on
 * the parsed value so upstream format drift degrades to a message, never
 * a white screen.
 */
export async function fetchJson<T = unknown>(
  url: string,
  init?: RequestInit,
  guard?: (v: unknown) => v is T,
): Promise<T> {
  let lastErr: ApiError | null = null;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 800 * attempt));
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, { ...init, signal: ctrl.signal });
      if (!res.ok) {
        lastErr = new ApiError(`HTTP ${res.status} from ${new URL(url).host}`, 'http', res.status);
        if (res.status === 429 || res.status >= 500) continue; // retryable
        throw lastErr;
      }
      const data: unknown = await res.json();
      if (guard && !guard(data)) {
        throw new ApiError(`Unexpected response shape from ${new URL(url).host}`, 'shape');
      }
      return data as T;
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.kind === 'http' && e.status !== 429 && (e.status ?? 0) < 500) throw e;
        if (e.kind === 'shape') throw e;
        lastErr = e;
      } else if (e instanceof DOMException && e.name === 'AbortError') {
        lastErr = new ApiError(`Timeout after ${TIMEOUT_MS / 1000}s: ${url}`, 'timeout');
      } else {
        lastErr = new ApiError(`Network error: ${(e as Error).message}`, 'network');
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new ApiError('Request failed', 'network');
}

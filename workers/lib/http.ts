export type FetchLike = typeof fetch;
export type SleepLike = (ms: number) => Promise<void>;

export interface FetchWithRetryOptions {
  fetchFn?: FetchLike;
  sleepFn?: SleepLike;
  randomFn?: () => number;
  logger?: Pick<Console, 'warn'>;
  maxAttempts?: number;
  baseDelayMs?: number;
  label?: string;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 1000;
const MAX_RETRY_AFTER_SECONDS = 30;

export function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) {
    return null;
  }
  const seconds = Number(headerValue.trim());
  if (
    Number.isFinite(seconds) &&
    seconds > 0 &&
    seconds <= MAX_RETRY_AFTER_SECONDS
  ) {
    return Math.round(seconds * 1000);
  }
  return null;
}

function computeBackoffMs(
  attempt: number,
  baseDelayMs: number,
  randomFn: () => number,
  retryAfterHeader?: string | null,
): number {
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader ?? null);
  if (retryAfterMs !== null) {
    return retryAfterMs;
  }
  const jitter = Math.floor(randomFn() * 250);
  return baseDelayMs * 2 ** (attempt - 1) + jitter;
}

/**
 * Ejecuta `fetch` con reintentos y backoff exponencial (máx. 3 intentos por defecto)
 * ante HTTP 429, 5xx o errores transitorios de red.
 */
export async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  options: FetchWithRetryOptions = {},
): Promise<Response> {
  const fetchFn = options.fetchFn ?? fetch;
  const sleepFn =
    options.sleepFn ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const randomFn = options.randomFn ?? Math.random;
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const label = options.label ?? url;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetchFn(url, init);
      if (!isRetryableHttpStatus(response.status) || attempt === maxAttempts) {
        return response;
      }

      const backoffMs = computeBackoffMs(
        attempt,
        baseDelayMs,
        randomFn,
        response.headers.get('retry-after'),
      );
      options.logger?.warn(
        `[HTTP] ${label} devolvió HTTP ${response.status} (intento ${attempt}/${maxAttempts}); reintentando en ${backoffMs} ms...`,
      );
      await sleepFn(backoffMs);
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts) {
        throw error;
      }

      const backoffMs = computeBackoffMs(attempt, baseDelayMs, randomFn);
      const message = error instanceof Error ? error.message : String(error);
      options.logger?.warn(
        `[HTTP] ${label} falló por red (${message}, intento ${attempt}/${maxAttempts}); reintentando en ${backoffMs} ms...`,
      );
      await sleepFn(backoffMs);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`Error agotando reintentos para ${label}`);
}

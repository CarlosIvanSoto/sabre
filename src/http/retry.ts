// Política de reintentos. Ver sabre-wiki/wiki/sdk/politica-de-reintentos-y-backoff.md.
import { SabreError } from '../errors/index.js';
import type { EventLogger } from '../logging/logger.js';

export interface RetryOptions {
  /** Reintentos después de la primera llamada (3 → hasta 4 llamadas en total). */
  maxRetries: number;
  /** Delay base del backoff exponencial, en milisegundos. */
  baseDelayMs: number;
}

export const DEFAULT_RETRY: Readonly<RetryOptions> = Object.freeze({ maxRetries: 3, baseDelayMs: 500 });

/** Piso mínimo de espera que documenta Sabre para 429/5xx de gateway. */
export const MIN_RETRY_DELAY_MS = 500;

/** Full jitter: aleatorio entre 0 y `baseDelayMs · 2^retry`, con piso de 500 ms. */
export function retryDelay(retry: number, baseDelayMs: number, random: () => number = Math.random): number {
  return Math.max(MIN_RETRY_DELAY_MS, Math.floor(random() * baseDelayMs * 2 ** retry));
}

/** Solo se reintenta un `SabreError` con `retryable: true` en una operación idempotente. */
export function shouldRetry(error: unknown, idempotent: boolean): boolean {
  return idempotent && error instanceof SabreError && error.retryable;
}

export function validateRetryOptions(retry: Partial<RetryOptions>, where: string): void {
  if (retry.maxRetries !== undefined && !(Number.isInteger(retry.maxRetries) && retry.maxRetries >= 0)) {
    throw new TypeError(`sabre-client: ${where}.maxRetries debe ser un entero >= 0`);
  }
  if (retry.baseDelayMs !== undefined && !(Number.isFinite(retry.baseDelayMs) && retry.baseDelayMs >= 0)) {
    throw new TypeError(`sabre-client: ${where}.baseDelayMs debe ser un número >= 0`);
  }
}

/** Espera `ms`, o rechaza con el motivo del `signal` si se aborta antes. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Qué hacer después del error de un intento. `delayMs`: esperar y pasar al siguiente intento.
 * `immediate`: repetir enseguida con el mismo número de intento, fuera del presupuesto (el
 * refresco reactivo del token de REST). En los dos casos se emite `sabre.request.retry` con `event`.
 *
 * `runWithRetries` no le pone tope a `immediate`: quien lo devuelve tiene que limitarlo (REST lo
 * hace una sola vez por request, con `reauthorized`). Un `next` que lo devuelva en cada error
 * repite sin espera y sin fin.
 */
export type RetryStep =
  | { delayMs: number; event: Record<string, unknown> }
  | { immediate: true; event: Record<string, unknown> };

export interface RetryLoop<T> {
  /**
   * Antes de cada intento, fuera del manejo de errores: si lanza, el error sale tal cual, sin
   * pasar por `next` (p. ej. el token de REST, que ya pasó por sus propios reintentos).
   */
  prepare?: () => Promise<void>;
  /** Un intento. `attempt` empieza en 0 y no avanza con un paso `immediate`. */
  send: (attempt: number) => Promise<T>;
  /** Decide con el error de un intento; `undefined` lo lanza. La política vive en cada transporte. */
  next: (error: unknown, attempt: number) => RetryStep | undefined;
  log: EventLogger;
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal | undefined;
}

/** Ciclo de reintentos común a REST y SOAP. Ver politica-de-reintentos-y-backoff.md (ADR-012). */
export async function runWithRetries<T>(loop: RetryLoop<T>): Promise<T> {
  for (let attempt = 0; ; ) {
    await loop.prepare?.();
    try {
      return await loop.send(attempt);
    } catch (error) {
      const step = loop.next(error, attempt);
      if (step === undefined) throw error;
      loop.log.emit('warn', 'sabre.request.retry', step.event);
      if ('immediate' in step) continue;
      await loop.sleep(step.delayMs, loop.signal);
      attempt++;
    }
  }
}

// Timeout por intento, común a REST y SOAP. Ver
// sabre-wiki/wiki/proyectos/sabre-client/decisiones/timeout-por-defecto.md (ADR-036).

/** 80 s por intento, en REST y en SOAP (ADR-036). */
export const DEFAULT_TIMEOUT_MS = 80_000;

/** El tope de `setTimeout`: con más, los runtimes lo disparan enseguida. */
export const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** `TypeError` si no es un número entre 0 (sin incluirlo) y `MAX_TIMEOUT_MS`, ni `Infinity`. */
export function validateTimeout(timeoutInMs: unknown): void {
  if (typeof timeoutInMs === 'number' && timeoutInMs > 0 && (timeoutInMs <= MAX_TIMEOUT_MS || timeoutInMs === Number.POSITIVE_INFINITY)) return;
  throw new TypeError(
    `sabre-client: timeoutInMs must be a number of milliseconds greater than 0 and up to ${MAX_TIMEOUT_MS}, or Infinity to disable the timeout`,
  );
}

/**
 * Venció el timeout del SDK, no el `signal` del consumidor. Interno: el transporte lo convierte en
 * `SabreGatewayError` y queda en su `cause`, con el mismo `name` que el de `AbortSignal.timeout`.
 */
export class AttemptTimeoutError extends Error {
  override name = 'TimeoutError';

  constructor(timeoutInMs: number) {
    super(`timed out after ${timeoutInMs} ms`);
  }
}

/** El mensaje del timeout si `error` es el de un intento que venció; `undefined` si es otro fallo. */
export function attemptTimeoutMessage(error: Error): string | undefined {
  return error.cause instanceof AttemptTimeoutError ? error.cause.message : undefined;
}

/**
 * Corre un intento (`fetch` y la lectura del cuerpo) con su propio timeout; con `Infinity`, sin él.
 * El `signal` que recibe `run` se aborta con lo que ocurra primero: el timeout o el `signal` del
 * consumidor, con su mismo motivo. La promesa rechaza en ese momento, con `AttemptTimeoutError` o
 * con el motivo del consumidor, aunque su `fetch` ignore el `signal`. Al terminar, de cualquier
 * forma, no quedan ni el temporizador ni el listener.
 */
export async function withTimeout<T>(timeoutInMs: number, signal: AbortSignal | undefined, run: (signal: AbortSignal | undefined) => Promise<T>): Promise<T> {
  const limited = timeoutInMs !== Number.POSITIVE_INFINITY;
  if (!limited && signal === undefined) return run(undefined);
  const controller = new AbortController();
  let cut: (reason: unknown) => void = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    cut = (reason) => {
      // Primero el rechazo: gana aunque `fetch` conteste al abort con un error propio.
      reject(reason);
      controller.abort(reason);
    };
  });
  const onAbort = () => cut(signal?.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timer = limited ? setTimeout(() => cut(new AttemptTimeoutError(timeoutInMs)), timeoutInMs) : undefined;
  try {
    return await Promise.race([run(controller.signal), interrupted]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

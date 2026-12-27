// Transporte REST del cliente `Sabre`: fetch JSON, detección de errores y reintentos.
// Ver sabre-wiki/wiki/sdk/manejo-y-mapeo-de-errores.md y politica-de-reintentos-y-backoff.md.
import { definedOnly, type ResolvedConfig } from '../config.js';
import { type SabreError, SabreGatewayError } from '../errors/index.js';
import { EventLogger } from '../logging/logger.js';
import { type RawRequestCapture, rawRequestHeaders, type SabreRawRequestCallback } from './raw-request.js';
import type { SabreRawResponse, SabreRawResponseCallback } from './raw-response.js';
import { type RetryOptions, retryDelay, runWithRetries, shouldRetry, sleep, validateRetryOptions } from './retry.js';
import { AttemptTimeoutError, validateTimeout, withTimeout } from './timeout.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Status de gateway REST reintentables (ver errores-comunes-api). */
const RETRYABLE_STATUS = new Set([429, 500, 503, 504]);

/**
 * Pasos 2–3 del orden de detección, aportados por cada servicio: recibe el body de una
 * respuesta 2xx y devuelve el error de su catálogo (orquestado, negocio o warning), o
 * `undefined` si la respuesta es data válida.
 */
export type ResponseClassifier = (body: unknown, response: Response) => SabreError | undefined;

export interface RestRequest {
  method: HttpMethod;
  /** Ruta relativa a la base URL, p. ej. `/v5/offers/shop`. */
  path: string;
  /** Nombre del servicio para errores y logs, p. ej. `'bargainFinderMax'`. */
  service: string;
  /**
   * Si la operación se puede repetir sin efectos duplicados. Las escrituras
   * (Create Booking, End Transaction) van en `false` y nunca se reintentan.
   */
  idempotent: boolean;
  query?: Record<string, string | number | boolean | undefined>;
  /** Se serializa como JSON, salvo `URLSearchParams`, que va como form-urlencoded. */
  body?: unknown;
  headers?: Record<string, string>;
  /** `false` para no pedir el header `Authorization` (p. ej. la propia request de token). */
  auth?: boolean;
  classify?: ResponseClassifier;
  retry?: Partial<RetryOptions>;
  signal?: AbortSignal;
  /** Timeout de cada intento, con la lectura del cuerpo; pisa el del cliente (ADR-036). */
  timeoutInMs?: number;
  /** Método público sin `sabre.`, p. ej. `'booking.get'`. Lo reciben `onRawResponse` y `onRawRequest`. */
  operation?: string;
  onRawResponse?: SabreRawResponseCallback;
  /** No se llama si `auth` es `false` (la request de token lleva la credencial). */
  onRawRequest?: SabreRawRequestCallback;
  /**
   * Se llama en cada intento, justo antes de `fetch`. Si lanza, el request no sale y el error se
   * propaga tal cual. Lo usan la emisión y el void para saber si algo pudo llegar a Sabre (ADR-031).
   */
  beforeSend?: () => void;
  /**
   * Se llama con el `SabreGatewayError` de un status HTTP no 2xx **de este request**, justo antes
   * de lanzarlo; no con los de la petición del token. Lo usan la emisión y el void para separar un
   * 4xx del servicio de uno del token (ADR-031, Q-156 y Q-159).
   */
  onHttpError?: (error: SabreGatewayError) => void;
}

/**
 * Último intento con respuesta HTTP (`last`) y último request mandado (`request`). Solo se lleva
 * si hay `onRawResponse` u `onRawRequest`.
 */
interface RawCapture {
  attempts: number;
  last?: { status: number; headers: Headers; body: string };
  request?: RawRequestCapture;
}

/** Fuente del header `Authorization` de los servicios (la implementa `AuthManager`). */
export interface AuthorizationProvider {
  /** Valor vigente del header, p. ej. `Bearer <token>`. */
  get(): Promise<string>;
  /** El gateway rechazó `authorization` con 401: descartarlo para que `get` traiga otro. */
  invalidate(authorization: string): void;
}

export interface RestTransportOptions {
  authorization?: AuthorizationProvider;
  /** Solo para tests: fuente de aleatoriedad del jitter. */
  random?: () => number;
  /** Solo para tests: espera entre reintentos. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export class RestTransport {
  readonly #config: ResolvedConfig;
  readonly #log: EventLogger;
  readonly #random: () => number;
  readonly #sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  #authorization: AuthorizationProvider | undefined;

  constructor(config: ResolvedConfig, options: RestTransportOptions = {}) {
    this.#config = config;
    this.#log = new EventLogger(config.logger);
    this.#authorization = options.authorization;
    this.#random = options.random ?? Math.random;
    this.#sleep = options.sleep ?? sleep;
  }

  /** @internal Para los avisos de las operaciones que no son de una request (p. ej. asientos con precio). */
  get log(): EventLogger {
    return this.#log;
  }

  /** Punto de enganche para `AuthManager`. */
  setAuthorizationProvider(provider: AuthorizationProvider | undefined): void {
    this.#authorization = provider;
  }

  async request<T>(request: RestRequest): Promise<T> {
    if (request.retry !== undefined) validateRetryOptions(request.retry, 'retry');
    if (request.timeoutInMs !== undefined) validateTimeout(request.timeoutInMs);
    const wantsRequest = request.onRawRequest !== undefined && request.auth !== false;
    const capture: RawCapture | undefined = request.onRawResponse === undefined && !wantsRequest ? undefined : { attempts: 0 };
    try {
      return await this.#attempts<T>(request, capture);
    } finally {
      // Antes de devolver o de lanzar: primero el último request que se mandó, aunque no haya
      // tenido respuesta, y después el último intento que tuvo respuesta HTTP.
      if (wantsRequest && capture?.request !== undefined) this.#deliverRawRequest(request, capture.request, capture.attempts);
      if (capture?.last !== undefined) this.#deliverRaw(request, { ...capture.last, attempts: capture.attempts });
    }
  }

  async #attempts<T>(request: RestRequest, capture: RawCapture | undefined): Promise<T> {
    const retry = { ...this.#config.retry, ...definedOnly(request.retry ?? {}) };
    let authorization: string | undefined;
    let reauthorized = false;
    return runWithRetries<T>({
      // Fuera del manejo de errores: un fallo al obtener el token ya pasó por sus propios reintentos.
      prepare: async () => {
        authorization = await this.#authorizationFor(request);
      },
      send: (attempt) => this.#send<T>(request, attempt, authorization, capture),
      next: (error, attempt) => {
        // Refresco reactivo: un solo reintento con token nuevo, fuera del presupuesto genérico.
        // Aplica también a escrituras: el 401 del gateway rechaza la request antes del proveedor.
        // El motivo de un abort no cuenta: puede ser el 401 de otra operación del consumidor.
        if (authorization !== undefined && !reauthorized && isUnauthorized(error) && !isAbortReason(error, request.signal)) {
          reauthorized = true;
          this.#authorization?.invalidate(authorization);
          return {
            immediate: true,
            event: {
              service: request.service,
              method: request.method,
              path: request.path,
              attempt: attempt + 1,
              reason: 'unauthorized',
              error: error as SabreError,
            },
          };
        }
        if (attempt >= retry.maxRetries || !shouldRetry(error, request.idempotent)) return undefined;
        const delayMs = retryDelay(attempt, retry.baseDelayMs, this.#random);
        return {
          delayMs,
          event: {
            service: request.service,
            method: request.method,
            path: request.path,
            attempt: attempt + 1,
            maxRetries: retry.maxRetries,
            delayMs,
            error: error as SabreError,
          },
        };
      },
      log: this.#log,
      sleep: this.#sleep,
      signal: request.signal,
    });
  }

  /** Un callback que lanza no rompe la operación: Create Booking no puede perder su localizador. */
  #deliverRaw(request: RestRequest, raw: Omit<SabreRawResponse, 'operation' | 'protocol'>): void {
    const operation = request.operation ?? request.service;
    try {
      request.onRawResponse?.({ operation, protocol: 'rest', ...raw });
    } catch (error) {
      this.#log.emit('warn', 'sabre.request.rawResponseHookFailed', {
        service: request.service,
        operation,
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  /** Igual que `#deliverRaw`: un callback que lanza no rompe la operación. */
  #deliverRawRequest(request: RestRequest, raw: RawRequestCapture, attempts: number): void {
    const operation = request.operation ?? request.service;
    try {
      request.onRawRequest?.({ operation, protocol: 'rest', ...raw, attempts });
    } catch (error) {
      this.#log.emit('warn', 'sabre.request.rawRequestHookFailed', {
        service: request.service,
        operation,
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  }

  async #authorizationFor(request: RestRequest): Promise<string | undefined> {
    if (request.auth === false || this.#authorization === undefined) return undefined;
    return this.#authorization.get();
  }

  async #send<T>(request: RestRequest, attempt: number, authorization: string | undefined, capture: RawCapture | undefined): Promise<T> {
    const url = this.#url(request);
    const headers = new Headers({ Accept: 'application/json', ...request.headers });
    const form = request.body instanceof URLSearchParams;
    if (request.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', form ? 'application/x-www-form-urlencoded' : 'application/json');
    }
    if (authorization !== undefined) headers.set('Authorization', authorization);

    const logContext = { service: request.service, method: request.method, path: request.path, attempt };
    this.#log.emit('debug', 'sabre.request.start', logContext);
    const startedAt = Date.now();

    let response: Response | undefined;
    let text: string;
    const body = request.body === undefined ? undefined : form ? String(request.body) : JSON.stringify(request.body);
    request.beforeSend?.();
    if (capture !== undefined) {
      capture.attempts++;
      if (request.onRawRequest !== undefined && request.auth !== false) {
        capture.request = { method: request.method, url, headers: rawRequestHeaders(headers), body };
      }
    }
    try {
      [response, text] = await withTimeout(request.timeoutInMs ?? this.#config.timeoutInMs, request.signal, async (signal) => {
        response = await this.#config.fetch(url, {
          method: request.method,
          headers,
          ...(body === undefined ? {} : { body }),
          ...(signal === undefined ? {} : { signal }),
        });
        return [response, await response.text()];
      });
    } catch (cause) {
      const timedOut = cause instanceof AttemptTimeoutError;
      // Un abort del consumidor sale tal cual, y también una conexión cortada al leer el cuerpo.
      if (!timedOut && (response !== undefined || isAbort(cause, request.signal))) throw cause;
      const error = timedOut
        ? // Una escritura pudo haberse hecho: `retryable: false`, para que nadie la repita a ciegas.
          new SabreGatewayError(`${request.service}: ${cause.message}`, { protocol: 'rest', retryable: request.idempotent, cause })
        : new SabreGatewayError(`${request.service}: fallo de red (${describe(cause)})`, { protocol: 'rest', retryable: true, cause });
      this.#log.emit('error', 'sabre.request.end', { ...logContext, durationMs: Date.now() - startedAt, error });
      throw error;
    }

    if (capture !== undefined) capture.last = { status: response.status, headers: response.headers, body: text };
    const parsed = parseBody(text);
    const endContext = { ...logContext, status: response.status, durationMs: Date.now() - startedAt };

    // Paso 1: HTTP status de gateway.
    if (!response.ok) {
      const error = gatewayError(request.service, response.status, parsed);
      this.#log.emit('error', 'sabre.request.end', { ...endContext, error });
      request.onHttpError?.(error);
      throw error;
    }

    // Pasos 2–3: catálogo propio del servicio.
    const serviceError = request.classify?.(parsed, response);
    if (serviceError !== undefined) {
      this.#log.emit('warn', 'sabre.request.end', { ...endContext, error: serviceError });
      throw serviceError;
    }

    // Paso 4: data.
    this.#log.emit('info', 'sabre.request.end', endContext);
    return parsed as T;
  }

  #url(request: RestRequest): string {
    const path = request.path.startsWith('/') ? request.path : `/${request.path}`;
    const url = new URL(path, this.#config.baseUrl);
    for (const [key, value] of Object.entries(request.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }
}

/** Body parseado como JSON; si no es JSON, el texto tal cual; vacío → `undefined`. */
function parseBody(text: string): unknown {
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function gatewayError(service: string, status: number, body: unknown): SabreGatewayError {
  const code = extractCode(body);
  const detail = extractDescription(body);
  return new SabreGatewayError(`${service}: HTTP ${status}${code === undefined ? '' : ` ${code}`}${detail === undefined ? '' : `: ${detail}`}`, {
    protocol: 'rest',
    status,
    retryable: RETRYABLE_STATUS.has(status),
    raw: body,
    ...(code === undefined ? {} : { code }),
  });
}

/**
 * Best-effort: el campo del código `ERR.2SG.*` no está confirmado (issue de fuente #21). Se
 * prueban `errorCode`, `error` y `errors[0].code`; este último, visto en un 401 de Get Seats
 * en CERT (`{ errors: [{ code: '305', descriptionText, statusText }] }`, 2026-10-31). Si no
 * viene, `errors[0].type`: un 502 de Get Seats `byPnrLocator` en CERT lo trae así
 * (`{ errors: [{ type: 'DOWNLINE_ERROR', description }] }`, 2026-11-02, #124).
 */
function extractCode(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  for (const key of ['errorCode', 'error'] as const) {
    const value = (body as Record<string, unknown>)[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return firstErrorField(body, 'code') ?? firstErrorField(body, 'type');
}

/** Detalle legible de `errors[0]`: `descriptionText` o, si no viene, `description`. */
function extractDescription(body: unknown): string | undefined {
  return firstErrorField(body, 'descriptionText') ?? firstErrorField(body, 'description');
}

function firstErrorField(body: unknown, key: string): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const errors = (body as { errors?: unknown }).errors;
  const first: unknown = Array.isArray(errors) ? errors[0] : undefined;
  if (typeof first !== 'object' || first === null) return undefined;
  const value = (first as Record<string, unknown>)[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function isUnauthorized(error: unknown): boolean {
  return error instanceof SabreGatewayError && error.protocol === 'rest' && error.status === 401;
}

/** El error es el motivo con el que el consumidor abortó el `signal`, no una respuesta de Sabre. */
function isAbortReason(error: unknown, signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true && error === signal.reason;
}

function isAbort(error: unknown, signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true || (error instanceof Error && error.name === 'AbortError');
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

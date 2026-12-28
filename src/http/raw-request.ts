// Request crudo que mandó el SDK, por operación. Ver ADR-029.
import type { SabreRawResponseCallback } from './raw-response.js';

/**
 * What the SDK sent over the network in the last attempt of an operation.
 *
 * ⚠️ The `body` and the `url` carry passenger data (PII): locators, names, contacts. The SDK never
 * sends them to the logger; whoever uses `onRawRequest` is responsible for where they are stored.
 */
export interface SabreRawRequest {
  /** The same value as in `onRawResponse`, e.g. `'booking.get'` or `'queue.access'`. */
  operation: string;
  protocol: 'rest' | 'soap';
  /** `'GET'`, `'POST'`… In SOAP, always `'POST'`. */
  method: string;
  /** Full URL, with the query string. */
  url: string;
  /** The headers that were sent, without `Authorization` (the whole header is removed). */
  headers: Headers;
  /**
   * The text that was sent, or `undefined` if the request had no body. In REST it is unchanged. In
   * SOAP it is the full envelope, with a single change: the value of each `BinarySecurityToken` is
   * replaced with `[REDACTED]`.
   */
  body: string | undefined;
  /** Attempts that got to call `fetch`, retries included (1 if there were none). */
  attempts: number;
}

/**
 * Called only once per operation, with the last attempt that was sent, before returning or throwing
 * and before `onRawResponse`. Unlike that one, it is also called if no attempt got an HTTP response
 * (network failure, `AbortError`). It is not called if the operation throws before sending
 * anything, nor for the auth calls: the OAuth token and `SessionCreateRQ` (`openSession`), which
 * carry credentials, and `SessionCloseRQ` (`close`).
 *
 * It is synchronous and its return value is ignored. If it throws, the SDK catches it, emits
 * `sabre.request.rawRequestHookFailed` to the logger (without the body) and the operation
 * continues.
 */
export type SabreRawRequestCallback = (raw: SabreRawRequest) => void;

/** Lo que se guarda de un intento, hasta entregarlo. */
export type RawRequestCapture = Omit<SabreRawRequest, 'operation' | 'protocol' | 'attempts'>;

/** Los headers que se entregan: una copia, sin `Authorization`. */
export function rawRequestHeaders(headers: HeadersInit): Headers {
  const copy = new Headers(headers);
  copy.delete('Authorization');
  return copy;
}

/**
 * Los campos de una operación REST para el transporte: `operation` y los callbacks que haya. Sin
 * callbacks, nada.
 */
export function rawHooks(
  options: { onRawResponse?: SabreRawResponseCallback | undefined; onRawRequest?: SabreRawRequestCallback | undefined },
  operation: string,
): { operation?: string; onRawResponse?: SabreRawResponseCallback; onRawRequest?: SabreRawRequestCallback } {
  const { onRawResponse, onRawRequest } = options;
  if (onRawResponse === undefined && onRawRequest === undefined) return {};
  return {
    operation,
    ...(onRawResponse === undefined ? {} : { onRawResponse }),
    ...(onRawRequest === undefined ? {} : { onRawRequest }),
  };
}

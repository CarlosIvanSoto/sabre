// Respuesta cruda de Sabre por request. Ver ADR-015.

/**
 * Response exactly as it came from Sabre, to store it next to the typed result.
 *
 * ⚠️ The `body` carries passenger data (PII). The SDK never sends it to the logger; whoever uses
 * `onRawResponse` is responsible for where it is stored.
 */
export interface SabreRawResponse {
  /** Public method without `sabre.`, e.g. `'booking.get'` or `'air.bargainFinderMax'`. */
  operation: string;
  protocol: 'rest' | 'soap';
  /** HTTP status of the attempt that is delivered. */
  status: number;
  headers: Headers;
  /**
   * Text exactly as it arrived, unparsed. `''` if it came empty. In SOAP it is the full envelope,
   * with a single change: the value of each `BinarySecurityToken` is replaced with `[REDACTED]`.
   */
  body: string;
  /** HTTP attempts made, retries included (1 if there were none). */
  attempts: number;
}

/**
 * Called only once per operation, with the response of the last HTTP attempt, before returning or
 * throwing: also when it ends in a `SabreBusinessError` or a `SabreGatewayError`. It is not called
 * if no attempt got an HTTP response, nor for the token calls.
 *
 * It is synchronous and its return value is ignored. If it throws, the SDK catches it, emits
 * `sabre.request.rawResponseHookFailed` to the logger (without the body) and the operation
 * continues.
 */
export type SabreRawResponseCallback = (raw: SabreRawResponse) => void;

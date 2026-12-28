// Cancel Booking (`POST /v1/trip/orders/cancelBooking`).
// Ver ADR-014 y sabre-wiki/wiki/sources/cancel-booking.md.
import { SabreError, type SabreGatewayError, SabreUncertainOutcomeError, type SabreUncertainOutcomeReason, type SabreWarning } from '../errors/index.js';
import type { SabreRawResponseCallback } from '../http/raw-response.js';
import type { RestTransport } from '../http/rest-transport.js';
import {
  type BookingResponseError,
  hasUnreadableVoid,
  isNothingDone,
  isObject,
  isWarning,
  nonEmpty,
  responseErrors,
  SYSTEM_SLOW_DOWN,
  toBusinessError,
  toWarning,
  voidFailureOutcome,
} from './booking-errors.js';
import type { Booking } from './create-booking.js';
import type { BookingSource } from './get-booking.js';
import { rawHooks, type SabreRawRequestCallback } from '../http/raw-request.js';
import { uncertainInFlight, VERIFY_VOID } from '../tickets/fulfill-tickets.js';

export const CANCEL_BOOKING_SERVICE = 'cancelBooking';
const CANCEL_BOOKING_OPERATION = 'booking.cancel';
/** «Confirmation is pending. Redisplay the booking»: con `VOID` es incierto (ADR-031). */
export const END_TRANSACTION_PROBLEM = 'END_TRANSACTION_PROBLEM';
/** Se agotó el tiempo de Sabre, no el nuestro: con `VOID` es incierto, como en `tickets.fulfill`. */
export const INTERNAL_SERVER_TIMEOUT = 'INTERNAL_SERVER_TIMEOUT';
/**
 * Volcado de objetos Java que Sabre puede poner en la `description` de `END_TRANSACTION_PROBLEM`:
 * `SystemSpecificResults@…[messages={MessageCondition@…[value=…, code=…]}]`. Es la forma
 * abreviada que reportó el consumidor, vista en producción, sin captura completa
 * (#273). Solo se reconoce esta forma.
 */
const MESSAGE_CONDITION = String.raw`MessageCondition@[0-9a-fA-F]+\[value=((?:(?!MessageCondition@)[\s\S])*?),\s*code=([\w.-]+)\]`;
const JAVA_DUMP = new RegExp(String.raw`SystemSpecificResults@[0-9a-fA-F]+\[messages=\{(?:${MESSAGE_CONDITION}(?:,\s*)?)+\}\]`, 'g');
const PATH = '/v1/trip/orders/cancelBooking';
/** Llega con `category: WARNING`, pero significa que no se canceló nada (decidido en #39). */
const NO_ITEMS_CANCELLED = 'NO_ITEMS_CANCELLED';
const ITEM_LISTS = ['flights', 'hotels', 'cars', 'trains', 'cruises', 'segments'] as const;

/** `HALT_ON_ERROR` (Sabre's default, with rollback) or `ALLOW_PARTIAL_CANCEL`. */
export type CancelBookingErrorPolicy = 'HALT_ON_ERROR' | 'ALLOW_PARTIAL_CANCEL';

export type FlightTicketOperation = 'VOID' | 'REFUND';

export type RefundDocumentsType = 'Tickets' | 'EMDs' | 'Tickets and EMDs';

/** Product to cancel, by the `itemId` that Get Booking returns (e.g. `flights[].itemId`). */
export interface BookingItemReference {
  itemId: string;
}

/**
 * Segment to cancel, by `id` or by `sequence`. Sabre advises against `sequence`: the position can
 * change between the read and the cancellation.
 */
export interface CancelSegmentReference {
  id?: string;
  sequence?: number;
}

/** `Notification` in the spec: `email` or `queuePlacement`, not both. It is sent as is. */
export interface CancelBookingNotification {
  email?: 'DEFAULT' | 'INVOICE' | 'ETICKET' | 'ETICKET_PDF' | 'ITINERARY' | 'ITINERARY_PDF';
  queuePlacement?: Array<Record<string, unknown>>;
}

/**
 * `CancelBookingRequest` in the v1.33 spec. Tier 1 uses `cancelAll` or `flights[].itemId` on ATPCO
 * content; the fields for printers, notification, retention, non-electronic tickets and refund
 * documents are sent as is.
 *
 * `flightTicketOperation` and `offerItemId` (NDC) are also sent as is, but passing both throws
 * `TypeError` without calling the network. `'REFUND'` has no other logic of its own. `'VOID'` does,
 * because a void is irreversible (ADR-031):
 *
 * - It succeeds only if the response has `voidedTickets` and nothing that counts as an error.
 * - It throws `SabreBusinessError` if nothing was voided: Sabre says that it did nothing, or rejects
 *   the request as invalid.
 * - It throws `SabreUncertainOutcomeError` if it is unknown whether anything was voided, or whether
 *   everything was: for example, a network failure, a timeout or a 5xx after the request was sent,
 *   `END_TRANSACTION_PROBLEM` (without `VOID`, only a warning) or an error along with `voidedTickets`.
 *   Check with `booking.get` before retrying.
 *
 * `booking.cancel` has the full list of outcomes.
 */
export interface CancelBookingRequest {
  /** PNR locator or Order ID (`^[A-Z0-9]{6,}$`). The only required field. */
  confirmationId: string;
  bookingSource?: BookingSource;
  /** Cancels all the segments. It cannot be combined with the lists. */
  cancelAll?: boolean;
  flights?: BookingItemReference[];
  hotels?: BookingItemReference[];
  cars?: BookingItemReference[];
  trains?: BookingItemReference[];
  cruises?: BookingItemReference[];
  segments?: CancelSegmentReference[];
  /** If not set, Sabre applies `HALT_ON_ERROR`: if something fails, it undoes what was already cancelled. */
  errorHandlingPolicy?: CancelBookingErrorPolicy;
  /** If `true`, the response has the resulting state in `booking`. */
  retrieveBooking?: boolean;
  /** Signature of the change in the PNR. Sabre uses `LW CANCEL API` by default. */
  receivedFrom?: string;
  /** The context is not reverted at the end. */
  targetPcc?: string;
  /** `'VOID'` is irreversible and has its own outcomes: see above. It cannot be combined with `offerItemId`. */
  flightTicketOperation?: FlightTicketOperation;
  /** NDC only. It cannot be combined with `flightTicketOperation`. */
  offerItemId?: string;
  notification?: CancelBookingNotification;
  designatePrinters?: Array<Record<string, unknown>>;
  retentionEndDate?: string;
  retentionLabel?: string;
  voidNonElectronicTickets?: boolean;
  refundDocumentsType?: RefundDocumentsType;
}

export interface CancelBookingOptions {
  /**
   * With `flightTicketOperation: 'VOID'`, aborting **after** the request is sent does not undo the
   * void: it throws `SabreUncertainOutcomeError` with `reason: 'ABORTED'` and the reason of the
   * `signal` in `cause`, whether it is an `AbortError`, the `TimeoutError` of
   * `AbortSignal.timeout(ms)` or one of your own. Before it is sent, and always without `VOID`, the
   * reason is propagated as is.
   */
  signal?: AbortSignal;
  /**
   * Timeout of each attempt, in milliseconds, response body included; overrides the client's.
   * `Infinity` disables it. A timeout never retries the cancel: with `flightTicketOperation: 'VOID'`
   * it throws `SabreUncertainOutcomeError` with `reason: 'TRANSPORT'`, and without it,
   * `SabreGatewayError` with `retryable: false`.
   */
  timeoutInMs?: number;
  /** Raw response of the last HTTP attempt. The body carries PII: see `SabreRawResponse`. */
  onRawResponse?: SabreRawResponseCallback;
  /** Raw request of the last attempt that was sent, without `Authorization`. It carries PII: see `SabreRawRequest`. */
  onRawRequest?: SabreRawRequestCallback;
}

/** `CancelBookingResponse` tal cual llega de Sabre. */
export interface RawCancelBookingResponse {
  timestamp?: string;
  request?: CancelBookingRequest;
  booking?: Booking;
  tickets?: Array<Record<string, unknown>>;
  voidedTickets?: string[];
  refundedTickets?: string[];
  flightRefunds?: Array<Record<string, unknown>>;
  errors?: BookingResponseError[];
}

/** Successful cancellation: without fatal errors and without `NO_ITEMS_CANCELLED`. */
export interface CancelBookingResponse {
  timestamp?: string;
  /** Echo of the request with Sabre's defaults filled in. */
  request?: CancelBookingRequest;
  /** Resulting state of the booking, nested (only with `retrieveBooking: true`). */
  booking?: Booking;
  tickets?: Array<Record<string, unknown>>;
  voidedTickets?: string[];
  refundedTickets?: string[];
  flightRefunds?: Array<Record<string, unknown>>;
  /**
   * Items of `errors[]` with `category: WARNING`. With `END_TRANSACTION_PROBLEM` the confirmation
   * was left pending: check the result with `sabre.booking.get`.
   */
  warnings: SabreWarning[];
}

/**
 * Cancel Booking: escritura sin reintento automático. Solo el reintento reactivo ante 401,
 * que el gateway rechaza antes de llegar al proveedor.
 *
 * Con `flightTicketOperation: 'VOID'` sigue ADR-031: lo que pudo haber llegado a Sabre sin una
 * respuesta legible (red, 5xx, un 4xx que no sea 400, 401, 403 ni 429, cuerpo ilegible o
 * cortado, abort o timeout en vuelo) y los 2xx que no aclaran si se anuló (ver `classifyVoid`)
 * lanzan `SabreUncertainOutcomeError`, porque el void es irreversible. Un 429 sale con
 * `retryable: false`.
 */
export async function cancelBooking(
  transport: RestTransport,
  request: CancelBookingRequest,
  options: CancelBookingOptions = {},
): Promise<CancelBookingResponse> {
  validateCancelBookingRequest(request);
  const voiding = request.flightTicketOperation === 'VOID';
  let sent = false;
  let reply: SabreGatewayError | undefined;
  const beforeSend = () => {
    options.signal?.throwIfAborted();
    sent = true;
  };
  const onHttpError = (error: SabreGatewayError) => {
    reply = error;
  };
  let body: RawCancelBookingResponse;
  try {
    body = await transport.request<RawCancelBookingResponse>({
      method: 'POST',
      path: PATH,
      service: CANCEL_BOOKING_SERVICE,
      idempotent: false,
      body: request,
      classify: voiding ? (parsed) => classifyVoid(parsed, request.confirmationId) : classifyCancelBooking,
      ...(voiding ? { beforeSend, onHttpError } : {}),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.timeoutInMs === undefined ? {} : { timeoutInMs: options.timeoutInMs }),
      ...rawHooks(options, CANCEL_BOOKING_OPERATION),
    });
  } catch (error) {
    if (!voiding) throw error;
    throw uncertainInFlight(error, {
      sent,
      confirmationId: request.confirmationId,
      operation: CANCEL_BOOKING_OPERATION,
      service: CANCEL_BOOKING_SERVICE,
      signal: options.signal,
      reply,
    });
  }
  return toCancelBookingResponse(body);
}

/**
 * El void: éxito solo si hay `voidedTickets` y ningún error que no sea un aviso. En este orden:
 *
 * - `END_TRANSACTION_PROBLEM` («Confirmation is pending», que sin `VOID` es solo un aviso) o
 *   `INTERNAL_SERVER_TIMEOUT`, en cualquier categoría: incierto. Van primero: con ellos, ningún otro
 *   error prueba que no se anuló. Si lo hay, el `SabreBusinessError` queda en `cause`.
 * - Un error, o `SYSTEM_SLOW_DOWN` en cualquier categoría, junto con `voidedTickets`: incierto
 *   `PARTIALLY_APPLIED`, con los anulados en `tickets` y el `SabreBusinessError` en `cause`.
 * - Sin `voidedTickets`, decide `voidFailureOutcome`: `SabreBusinessError` solo si Sabre dice que no
 *   hizo nada o si todo lo que trae es de validación, y nunca si trae algo ilegible. Lo demás es
 *   incierto, con ese error en `cause` si lo hay: `DOWNLINE_SERVICE_ERROR` con su `reason`, y el
 *   resto, `UNPARSEABLE`. Aquí entran
 *   `UNABLE_TO_VOID_TICKET` (por localizador no se sabe cuántos boletos había), `SYSTEM_SLOW_DOWN`,
 *   un 2xx que no es un objeto y uno sin errores, aunque traiga avisos.
 */
function classifyVoid(body: unknown, confirmationId: string): SabreError | undefined {
  const response: RawCancelBookingResponse = isObject(body) ? body : {};
  const items = responseErrors(response);
  const voided = voidedOf(response);
  const voidUncertain = (reason: SabreUncertainOutcomeReason, detail: string, cause?: SabreError) =>
    new SabreUncertainOutcomeError(
      `${CANCEL_BOOKING_SERVICE}: it is unknown whether the void was carried out (${reason}: ${detail}). Check with ${VERIFY_VOID} before retrying.`,
      {
        operation: CANCEL_BOOKING_OPERATION,
        confirmationId,
        reason,
        tickets: voided.map((number) => ({ number })),
        warnings: items.filter(isWarning).map(warningOf),
        raw: body,
        ...(cause === undefined ? {} : { cause }),
      },
    );
  if (!isObject(body)) return voidUncertain('UNPARSEABLE', '2xx response without a JSON object');
  // Estos cuentan como error aunque lleguen como aviso. `SYSTEM_SLOW_DOWN` es el principal: con él,
  // un `NO_ITEMS_CANCELLED` no prueba que no se anuló nada, y su código engañaría a quien lo lea.
  const decisive = items.find((item) => item.type === SYSTEM_SLOW_DOWN) ?? items.find(isNothingDone);
  const failure = decisive === undefined ? classifyCancelBooking(body) : failureLedBy(decisive, items);
  const pending = items.find((item) => item.type === END_TRANSACTION_PROBLEM);
  if (pending !== undefined) {
    return voidUncertain('END_TRANSACTION_PROBLEM', readableDescription(pending.description) ?? 'Confirmation is pending', failure);
  }
  const timeout = items.find((item) => item.type === INTERNAL_SERVER_TIMEOUT);
  if (timeout !== undefined) return voidUncertain('INTERNAL_SERVER_TIMEOUT', timeout.description ?? 'Sabre timed out', failure);
  if (voided.length > 0) {
    if (failure === undefined) return undefined;
    return voidUncertain('PARTIALLY_APPLIED', `${voided.length} ticket(s) already voided, and an error`, failure);
  }
  const outcome = voidFailureOutcome(items, { unreadable: hasUnreadableVoid(body) });
  if (outcome === 'rejected' && failure !== undefined) return failure;
  const codes = items.map((item) => item.type).filter(nonEmpty);
  const detail = `2xx response without readable voidedTickets${codes.length === 0 ? ' or a recognizable error' : `, with ${codes.join(', ')}`}`;
  return voidUncertain(outcome === 'rejected' ? 'UNPARSEABLE' : outcome, detail, failure);
}

/** El `SabreBusinessError` de `lead`, con los demás errores en `errors` y los avisos en `warnings`. */
function failureLedBy(lead: BookingResponseError, items: readonly BookingResponseError[]): SabreError {
  const others = items.filter((item) => item !== lead);
  const isFailure = (item: BookingResponseError) => !isWarning(item) || isNothingDone(item);
  return toBusinessError(CANCEL_BOOKING_SERVICE, lead, {
    warnings: others.filter((item) => !isFailure(item)).map(warningOf),
    errors: others.filter(isFailure).map(errorOf),
  });
}

function voidedOf(body: RawCancelBookingResponse): string[] {
  return Array.isArray(body.voidedTickets) ? body.voidedTickets.filter(nonEmpty) : [];
}

/** Combinaciones que Sabre rechaza seguro (`INVALID_FLAGS_COMBINATION`, `CANCEL_DATA_MISSING`). */
function validateCancelBookingRequest(request: CancelBookingRequest): void {
  if (!isObject(request) || !nonEmpty(request.confirmationId)) {
    throw new TypeError('sabre-client: booking.cancel expects { confirmationId: string, ... }');
  }
  const lists = ITEM_LISTS.join(', ');
  if (request.cancelAll === true) {
    if (ITEM_LISTS.some((list) => request[list] !== undefined)) {
      throw new TypeError(`sabre-client: booking.cancel cannot combine cancelAll with lists (${lists})`);
    }
  } else if (!ITEM_LISTS.some((list) => Array.isArray(request[list]) && request[list].length > 0)) {
    throw new TypeError(`sabre-client: booking.cancel needs cancelAll: true or at least one list (${lists})`);
  }
  if (request.offerItemId !== undefined && request.flightTicketOperation !== undefined) {
    throw new TypeError('sabre-client: booking.cancel cannot combine offerItemId with flightTicketOperation');
  }
}

/**
 * Paso 3 del orden de detección. Éxito = ningún error que no sea `WARNING` y ningún
 * `NO_ITEMS_CANCELLED`. Si no:
 *
 * - Con `NO_ITEMS_CANCELLED`: `SabreBusinessError` con ese código; los errores que explican
 *   el fallo van en `errors` y los demás avisos en `warnings`.
 * - Sin él: `SabreBusinessError` con el primer error que no sea `WARNING`, el resto en
 *   `errors` y los avisos en `warnings`.
 */
export function classifyCancelBooking(body: unknown): SabreError | undefined {
  if (!isObject(body)) {
    return new SabreError(`${CANCEL_BOOKING_SERVICE}: malformed response, expected an object`, {
      retryable: false,
      raw: body,
    });
  }
  const items = responseErrors(body as RawCancelBookingResponse);
  const nothingCancelled = items.find(isNoItemsCancelled);
  const warnings = items.filter((item) => isWarning(item) && !isNoItemsCancelled(item)).map(warningOf);
  const fatal = items.filter((item) => !isWarning(item));

  if (nothingCancelled !== undefined) {
    return toBusinessError(CANCEL_BOOKING_SERVICE, nothingCancelled, { warnings, errors: fatal.map(errorOf) });
  }
  const [first, ...rest] = fatal;
  if (first === undefined) return undefined;
  return toBusinessError(CANCEL_BOOKING_SERVICE, first, { warnings, errors: rest.map(errorOf) });
}

/** Solo para respuestas con éxito (ver `classifyCancelBooking`): `errors[]` trae solo avisos. */
function toCancelBookingResponse(body: RawCancelBookingResponse): CancelBookingResponse {
  const { errors: _errors, ...rest } = body;
  return { ...rest, warnings: responseErrors(body).map(warningOf) };
}

function isNoItemsCancelled(item: BookingResponseError): boolean {
  return item.type === NO_ITEMS_CANCELLED;
}

function warningOf(item: BookingResponseError): SabreWarning {
  if (item.type !== END_TRANSACTION_PROBLEM) return toWarning(CANCEL_BOOKING_SERVICE, item);
  return toWarning(CANCEL_BOOKING_SERVICE, item, readableDescription(item.description));
}

/**
 * Cambia el volcado Java por `value (code)`; un texto que no lo trae queda igual.
 * @internal Lo usa también `tickets.void`.
 */
export function readableDescription(description: string | undefined): string | undefined {
  if (typeof description !== 'string') return description;
  return description.replace(JAVA_DUMP, (dump) =>
    Array.from(dump.matchAll(new RegExp(MESSAGE_CONDITION, 'g')), ([, value, code]) => `${value} (${code})`).join('; '),
  );
}

function errorOf(item: BookingResponseError) {
  return toBusinessError(CANCEL_BOOKING_SERVICE, item);
}

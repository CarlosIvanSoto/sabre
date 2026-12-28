// Fulfill Flight Tickets (`POST /v1/trip/orders/fulfillFlightTickets`), con los desenlaces de
// ADR-031.
import {
  type SabreBusinessError,
  SabreError,
  SabreGatewayError,
  SabreUncertainOutcomeError,
  type SabreUncertainOutcomeReason,
  type SabreUncertainTicket,
  type SabreWarning,
} from '../errors/index.js';
import type { BookingTotalValues } from '../booking/booking-types.js';
import { type BookingResponseError, isObject, isWarning, nonEmpty, responseErrors, toBusinessError, toWarning } from '../booking/booking-errors.js';
import type { BookingSource } from '../booking/get-booking.js';
import { rawHooks, type SabreRawRequestCallback } from '../http/raw-request.js';
import type { SabreRawResponseCallback } from '../http/raw-response.js';
import type { RestTransport } from '../http/rest-transport.js';
import { attemptTimeoutMessage } from '../http/timeout.js';

export const FULFILL_TICKETS_SERVICE = 'fulfillFlightTickets';
export const FULFILL_TICKETS_OPERATION = 'tickets.fulfill';
const PATH = '/v1/trip/orders/fulfillFlightTickets';
/** El texto con el que Sabre dice que no emitió, en `INTERNAL_SERVER_TIMEOUT` y otros. */
const NO_NEW_TICKETS = /no new tickets have been issued/i;
/**
 * Cómo se verifica un void: `tickets.verify` responde si se emitió, no si se anuló.
 * @internal
 */
export const VERIFY_VOID = 'booking.get (a voided ticket has ticketStatusCode TV)';

/** `PriceQuoteHandlingMethodEnum` in the v1.33 spec. */
export type PriceQuoteHandlingMethod = 'Reprice' | 'Override' | 'Quit';

/** `FulfillErrorPolicyEnum` in the v1.33 spec. Sabre uses `ALLOW_PARTIAL_FULFILLMENT` by default. */
export type FulfillErrorPolicy = 'ALLOW_PARTIAL_FULFILLMENT' | 'HALT_ON_INVALID_MINIMUM_CONNECTING_TIME_ERROR';

/** `FormOfPaymentTypeEnum` in the v1.33 spec (Fulfill accepts a subset, depending on the content). */
export type FulfillFormOfPaymentType =
  | 'PAYMENTCARD'
  | 'CASH'
  | 'CHECK'
  | 'MISCELLANEOUS'
  | 'INSTALLMENTS'
  | 'VIRTUAL_CARD'
  | 'AGENCY_NAME'
  | 'AGENCY_IATA'
  | 'CORPORATE'
  | 'COMPANY_NAME'
  | 'VOUCHER'
  | 'DOCKET'
  | 'GOVERNMENT_TRAVEL_REQUEST'
  | 'INVOICE';

/** `FulfillFormOfPayment` in the v1.33 spec. The card and installment fields are sent as is. */
export interface FulfillFormOfPayment {
  type: FulfillFormOfPaymentType;
  cardTypeCode?: string;
  cardNumber?: string;
  cardSecurityCode?: string;
  /** `YYYY-MM`. */
  expiryDate?: string;
  extendedPayment?: number;
  miscellaneousCreditCode?: string;
  numberOfInstallments?: number;
  airlinePlanCode?: string;
  installmentAmount?: string;
  manualApprovalCode?: string;
  virtualCardCode?: string;
  [field: string]: unknown;
}

/** `PaymentMethod` in the spec: indexes into `formsOfPayment`, starting at 1. */
export interface FulfillPayment {
  primaryFormOfPayment: number;
  secondaryFormOfPayment?: number;
  /** Amount on the second form of payment (`^[0-9]+(\.[0-9]{1,3})?$`). */
  amountOnSecondFormOfPayment?: string;
}

/**
 * `FulfillQualifiers` in the spec. The commission goes in `commissionAmount` **or**
 * `commissionPercentage`, never both. A PCC may require it: without it, Sabre answers
 * `COMMISSION REQUIRED` (CERT, 2026-11-12).
 */
export interface FulfillTicketingQualifiers {
  commissionAmount?: string;
  commissionPercentage?: string;
  endorsements?: Record<string, unknown>;
  tourCode?: string;
  priceQuoteRecordIds?: number[];
  travelerIndices?: number[];
  [field: string]: unknown;
}

/** `FulfillmentDetails` in the spec: one issuance (tickets and, with `ancillaryIds`, EMDs). */
export interface FulfillmentDetails {
  payment?: FulfillPayment;
  ticketingQualifiers?: FulfillTicketingQualifiers;
  /** EMD: the `itemId` of the ancillaries in the booking. */
  ancillaryIds?: string[];
  /** Canada only. */
  serviceFee?: Record<string, unknown>;
  /** NDC only. */
  payer?: Record<string, unknown>;
}

/**
 * `PrinterAddress` in the v1.33 spec. **A profile goes on its own**, in a single item of
 * `designatePrinters`; otherwise, all the items must be of the same printer type.
 */
export interface FulfillPrinterAddress {
  /** Printer profile of the issuing PCC (`PP*`). */
  profileNumber?: number;
  /** Ticket printer: LNIATA (`address`) or stock code (`countryCode`, e.g. `MX`). */
  ticket?: { address?: string; countryCode?: string };
  hardcopy?: { address?: string; spacing?: string };
  invoiceItinerary?: string;
}

/** `FulfillTicketsRequest` in the v1.33 spec. */
export interface FulfillTicketsRequest {
  /** PNR locator or Order ID (`^[A-Z0-9]{6,}$`). */
  confirmationId: string;
  /** 1 to 99 issuances. */
  fulfillments: FulfillmentDetails[];
  /** 1 to 10. ATPCO needs at least one. */
  formsOfPayment?: FulfillFormOfPayment[];
  /** ATPCO needs it: see `FulfillPrinterAddress`. */
  designatePrinters?: FulfillPrinterAddress[];
  /** Issuing PCC (context change, `^[A-Z0-9]{3,4}$`). */
  targetPcc?: string;
  bookingSource?: BookingSource;
  errorHandlingPolicy?: FulfillErrorPolicy[];
  retainAccounting?: boolean;
  receivedFrom?: string;
  travelers?: Array<Record<string, unknown>>;
  agency?: Record<string, unknown>;
  generateSingleInvoice?: boolean;
  /** Wait (0 to 10000 ms) of the *ghost ticket* validation. */
  commitTicketToBookingWaitTime?: number;
  acceptNegotiatedFare?: boolean;
  /**
   * **The SDK sends `false` by default** (Sabre uses `true`): an automatic issuance never pays a
   * price that nobody saw (ADR-019). With `false` and a new price, Sabre answers `PRICE_MISMATCH`.
   */
  acceptPriceChanges?: boolean;
  backDatePriceQuoteMethod?: PriceQuoteHandlingMethod;
  /** **The SDK sends `'Quit'` by default** (Sabre uses `Reprice`), for the same reason as `acceptPriceChanges`. */
  priceQuoteExpirationMethod?: PriceQuoteHandlingMethod;
  notificationEmail?: 'DEFAULT' | 'INVOICE' | 'ETICKET' | 'ETICKET_PDF' | 'ITINERARY' | 'ITINERARY_PDF';
  returnRequest?: boolean;
}

export interface FulfillTicketsOptions {
  /**
   * Aborting **after** the request is sent does not undo the issuance: it throws
   * `SabreUncertainOutcomeError` with `reason: 'ABORTED'` and the reason of the `signal` in
   * `cause`, whether it is an `AbortError`, the `TimeoutError` of `AbortSignal.timeout(ms)` or one
   * of your own. Before it is sent, the reason is propagated as is and nothing is issued.
   */
  signal?: AbortSignal;
  /**
   * Timeout of each attempt, in milliseconds, response body included; overrides the client's.
   * `Infinity` disables it. Once the request was sent, a timeout does not undo the issuance: it throws
   * `SabreUncertainOutcomeError` with `reason: 'TRANSPORT'`, and it is never retried.
   */
  timeoutInMs?: number;
  /** Raw response of the last HTTP attempt. The body carries PII: see `SabreRawResponse`. */
  onRawResponse?: SabreRawResponseCallback;
  /** Raw request that was sent, without `Authorization`. It carries PII: see `SabreRawRequest`. */
  onRawRequest?: SabreRawRequestCallback;
  /** Not accepted: the issuance is never retried. Only `{ maxRetries: 0 }`, or nothing. */
  retry?: { maxRetries?: number };
}

/** `FulfillTicket` in the v1.33 spec. */
export interface FulfilledTicket {
  /** Document number. E.g. `0167489825830`. */
  number: string;
  /** `YYYY-MM-DD`. */
  date: string;
  travelerGivenName?: string;
  travelerSurname?: string;
  payment: BookingTotalValues;
  /** `Issued`, `Voided` or `Refunded/Exchanged`. */
  ticketStatusName?: string;
  /** `TE` (ATPCO ticket), `ME` (EMD), `TO` (NDC); `TV` voided. */
  ticketStatusCode?: string;
  ticketingPcc?: string;
  /** ATPCO only: the number was committed to the PNR. */
  isCommitted?: boolean;
}

/** Lo que devuelve Fulfill tal cual. */
export interface RawFulfillTicketsResponse {
  timestamp?: string;
  tickets?: FulfilledTicket[];
  request?: FulfillTicketsRequest;
  errors?: BookingResponseError[];
  warnings?: BookingResponseError[];
}

/**
 * Issuance with real tickets. **`partial` is not a complete issuance**: there are issued tickets,
 * which must be stored, and others that are missing (for example, `PARTIAL_FULFILLMENT` because of
 * a FOID or a card). Do not issue again blindly: `sabre.tickets.verify` first.
 */
export interface FulfillTicketsResponse {
  status: 'issued' | 'partial';
  confirmationId: string;
  tickets: FulfilledTicket[];
  /** `warnings[]` and the `WARNING` items of `errors[]`. */
  warnings: SabreWarning[];
  /** Errors that came along with issued tickets (only in `partial`). */
  errors: SabreBusinessError[];
  /** Sabre's `timestamp`, as is (no zone). */
  timestamp?: string;
  /** Echo of the request with Sabre's defaults filled in. */
  request?: FulfillTicketsRequest;
}

/** `TypeError` sin red ante una forma que Sabre rechazaría seguro, o ante `retry`. */
export function validateFulfillTicketsRequest(request: FulfillTicketsRequest, options: FulfillTicketsOptions): void {
  const fail = (message: string): never => {
    throw new TypeError(`sabre-client: tickets.fulfill ${message}`);
  };
  if (!isObject(request) || !nonEmpty(request.confirmationId)) fail('expects { confirmationId: string, fulfillments: [...] }');
  if (!Array.isArray(request.fulfillments) || request.fulfillments.length === 0 || request.fulfillments.length > 99) {
    fail('needs fulfillments with 1 to 99 items');
  }
  for (const [index, fulfillment] of request.fulfillments.entries()) {
    const qualifiers = isObject(fulfillment) ? (fulfillment as FulfillmentDetails).ticketingQualifiers : undefined;
    if (qualifiers?.commissionAmount !== undefined && qualifiers.commissionPercentage !== undefined) {
      fail(`cannot combine commissionAmount with commissionPercentage (fulfillments[${index}])`);
    }
  }
  const printers = request.designatePrinters ?? [];
  if (printers.length > 1 && printers.some((printer) => printer.profileNumber !== undefined)) {
    fail('accepts a printer profile only on its own, as the single item of designatePrinters');
  }
  const retries = options.retry?.maxRetries;
  if (retries !== undefined && retries !== 0) fail('is never retried: retry.maxRetries can only be 0');
}

/**
 * Fulfill: emite. Nunca se reintenta (ADR-031): ni el transporte ni los errores marcados como
 * temporales. Solo el 401 del gateway se repite una vez con un token nuevo, porque el gateway lo
 * rechaza antes de llegar a Fulfill.
 */
export async function fulfillTickets(
  transport: RestTransport,
  request: FulfillTicketsRequest,
  options: FulfillTicketsOptions = {},
): Promise<FulfillTicketsResponse> {
  validateFulfillTicketsRequest(request, options);
  const { confirmationId } = request;
  const body: FulfillTicketsRequest = { acceptPriceChanges: false, priceQuoteExpirationMethod: 'Quit', ...request };
  let sent = false;
  let reply: SabreGatewayError | undefined;
  let response: RawFulfillTicketsResponse;
  try {
    response = await transport.request<RawFulfillTicketsResponse>({
      method: 'POST',
      path: PATH,
      service: FULFILL_TICKETS_SERVICE,
      idempotent: false,
      retry: { maxRetries: 0 },
      body,
      classify: (parsed) => classifyFulfillTickets(parsed, confirmationId),
      beforeSend: () => {
        options.signal?.throwIfAborted();
        sent = true;
      },
      onHttpError: (error) => {
        reply = error;
      },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.timeoutInMs === undefined ? {} : { timeoutInMs: options.timeoutInMs }),
      ...rawHooks(options, FULFILL_TICKETS_OPERATION),
    });
  } catch (error) {
    throw uncertainInFlight(error, {
      sent,
      confirmationId,
      operation: FULFILL_TICKETS_OPERATION,
      service: FULFILL_TICKETS_SERVICE,
      signal: options.signal,
      reply,
    });
  }
  return toFulfillTicketsResponse(response, confirmationId);
}

/** Lo que `uncertainInFlight` necesita saber de la llamada. */
export interface InFlight {
  /** Si el request llegó a mandarse (`beforeSend`). */
  sent: boolean;
  /** `''` en un `tickets.void` por `tickets`. */
  confirmationId: string;
  /** Método público sin `sabre.`. */
  operation: string;
  service: string;
  signal?: AbortSignal | undefined;
  /** The tickets of the request, in a `tickets.void` by `tickets`. */
  requestedTickets?: readonly string[] | undefined;
  /** El `SabreGatewayError` del HTTP no 2xx del propio servicio, si lo hubo (`onHttpError`). */
  reply?: SabreGatewayError | undefined;
}

/**
 * Lo que pudo haber llegado a Sabre sin una respuesta legible pasa a incierto (ADR-031):
 *
 * - `ABORTED`: el `signal` se abortó con el request ya mandado, con cualquier motivo.
 * - `TRANSPORT`: un fallo de red, o cualquier error que no es un `SabreError` con el request ya
 *   mandado (p. ej. la conexión se corta al leer el cuerpo).
 * - `GATEWAY_5XX`: cualquier HTTP `>= 500`, también los de un proxy o CDN (520, 522, 524).
 * - `UNPARSEABLE`: un 4xx del propio servicio (`reply`) que no es 400, 401, 403 ni 429 (p. ej.
 *   404, 408, 409 o 499, Q-159). La tabla de ADR-031 no le da desenlace, y no hay evidencia de
 *   que Sabre no lo haya hecho.
 *
 * El 429 del propio servicio sale como `SabreGatewayError` con `retryable: false`, como dice la
 * tabla de ADR-031: la emisión y el void no se reintentan.
 *
 * El resto sale tal cual: los demás `SabreError`, y **todo** error si el request nunca se mandó,
 * también un 5xx o un fallo de red al pedir el token (Q-156). Si ya se había mandado, un 401 del
 * servicio seguido de un 5xx o un fallo de red al renovar el token sigue siendo incierto; seguido
 * de un 4xx del token, no: ese error no es `reply`.
 * @internal Lo usan `tickets.fulfill`, `tickets.void` y el void de `booking.cancel`.
 */
export function uncertainInFlight(error: unknown, flight: InFlight): unknown {
  const { sent, confirmationId, operation, service, signal, requestedTickets, reply } = flight;
  const verify = operation === FULFILL_TICKETS_OPERATION ? 'tickets.verify' : VERIFY_VOID;
  const make = (reason: SabreUncertainOutcomeReason, detail: string) =>
    new SabreUncertainOutcomeError(`${service}: it is unknown whether the operation was carried out (${detail}). Check with ${verify} before retrying.`, {
      operation,
      confirmationId,
      reason,
      cause: error,
      ...(requestedTickets === undefined ? {} : { requestedTickets }),
    });
  const aborted = () => make('ABORTED', 'aborted after the request was sent');
  if (!sent) return error;
  // Antes que lo demás: el motivo del consumidor puede ser un `SabreError` de otra operación.
  if (signal?.aborted === true && error === signal.reason) return aborted();
  if (error instanceof SabreGatewayError && error.protocol === 'rest') {
    if (error.status === undefined) return make('TRANSPORT', attemptTimeoutMessage(error) ?? 'network failure without a response');
    if (error.status >= 500) return make('GATEWAY_5XX', `HTTP ${error.status} from the gateway`);
    if (error === reply && error.status >= 400 && !SETTLED_4XX.has(error.status)) {
      return make('UNPARSEABLE', `HTTP ${error.status} from the gateway, with no known outcome`);
    }
    if (error === reply && error.status === 429 && error.retryable) return notRetryable(error);
  }
  if (error instanceof SabreError) return error;
  if (signal?.aborted === true || isAbortLike(error)) return aborted();
  return make('TRANSPORT', 'failure without a readable response, after the request was sent');
}

/** El mismo `SabreGatewayError`, con `retryable: false`. */
function notRetryable(error: SabreGatewayError): SabreGatewayError {
  return new SabreGatewayError(error.message, {
    protocol: error.protocol,
    retryable: false,
    raw: error.raw,
    ...(error.status === undefined ? {} : { status: error.status }),
    ...(error.code === undefined ? {} : { code: error.code }),
    ...(error.cause === undefined ? {} : { cause: error.cause }),
  });
}

/** Los 4xx del gateway que la tabla de ADR-031 da por «no emitido» (o «no anulado»). */
const SETTLED_4XX = new Set([400, 401, 403, 429]);

/** El `AbortError` de un abort o el `TimeoutError` de `AbortSignal.timeout`. */
function isAbortLike(error: unknown): boolean {
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError');
}

/**
 * Paso 3 del orden de detección, sobre un 2xx. Devuelve el error a lanzar, o `undefined` si hay
 * boletos (`issued` o `partial`). Ver ADR-031, sección 2.
 */
export function classifyFulfillTickets(body: unknown, confirmationId: string): SabreError | undefined {
  if (!isObject(body)) {
    return uncertain('UNPARSEABLE', '2xx response without a JSON object', { confirmationId, raw: body });
  }
  const response = body as RawFulfillTicketsResponse;
  const items = allItems(response);
  const warnings = items.filter(isWarning).map((item) => toWarning(FULFILL_TICKETS_SERVICE, item));
  const fatal = items.filter((item) => !isWarning(item));
  const tickets = ticketsOf(response);
  const reported = tickets.map(uncertainTicket);
  const context = { confirmationId, tickets: reported, warnings, raw: body };
  const has = (type: string) => items.find((item) => item.type === type);

  const retrieve = has('UNABLE_TO_RETRIEVE_TICKETS');
  if (retrieve) return uncertain('UNABLE_TO_RETRIEVE_TICKETS', describe(retrieve), context);
  const notConfirmed = has('FULFILLMENT_NOT_CONFIRMED');
  if (notConfirmed) return uncertain('FULFILLMENT_NOT_CONFIRMED', describe(notConfirmed), context);
  const timeout = fatal.find((item) => item.type === 'INTERNAL_SERVER_TIMEOUT' && !NO_NEW_TICKETS.test(item.description ?? ''));
  if (timeout) return uncertain('INTERNAL_SERVER_TIMEOUT', describe(timeout), context);
  // Decisión del usuario (2026-11-12): siempre incierto, aunque diga «No new tickets have been issued».
  const downline = fatal.find((item) => item.type === 'DOWNLINE_SERVICE_ERROR');
  if (downline) return uncertain('DOWNLINE_SERVICE_ERROR', describe(downline), context);
  const card = fatal.find((item) => item.type === 'PAYMENT_CARD_ISSUE');
  if (card) return uncertain('PAYMENT_CARD_ISSUE', describe(card), context);

  const notCommitted = tickets.filter((ticket) => ticket.isCommitted === false);
  if (notCommitted.length > 0) {
    return uncertain('NOT_COMMITTED', `${notCommitted.length} ticket(s) issued but not committed to the PNR (ghost ticket)`, context);
  }
  if (tickets.length > 0) return undefined;

  const [first, ...rest] = fatal;
  if (first !== undefined) {
    return toBusinessError(FULFILL_TICKETS_SERVICE, first, { warnings, errors: rest.map((item) => toBusinessError(FULFILL_TICKETS_SERVICE, item)) });
  }
  // Un 2xx sin boletos ni errores: no confirma nada.
  return uncertain('FULFILLMENT_NOT_CONFIRMED', '2xx response without tickets or errors', context);
}

function toFulfillTicketsResponse(response: RawFulfillTicketsResponse, confirmationId: string): FulfillTicketsResponse {
  const items = allItems(response);
  const warnings = items.filter(isWarning).map((item) => toWarning(FULFILL_TICKETS_SERVICE, item));
  const errors = items.filter((item) => !isWarning(item)).map((item) => toBusinessError(FULFILL_TICKETS_SERVICE, item));
  const partial = errors.length > 0 || warnings.some((warning) => warning.code === 'PARTIAL_FULFILLMENT');
  return {
    status: partial ? 'partial' : 'issued',
    confirmationId,
    tickets: ticketsOf(response),
    warnings,
    errors,
    ...(response.timestamp === undefined ? {} : { timestamp: response.timestamp }),
    ...(response.request === undefined ? {} : { request: response.request }),
  };
}

/** `errors[]` y `warnings[]` (Fulfill los separa; Create, Get y Cancel no). */
function allItems(response: RawFulfillTicketsResponse): BookingResponseError[] {
  return [...responseErrors(response), ...(Array.isArray(response.warnings) ? responseErrors({ errors: response.warnings }) : [])];
}

function ticketsOf(response: RawFulfillTicketsResponse): FulfilledTicket[] {
  return Array.isArray(response.tickets) ? response.tickets.filter((ticket) => isObject(ticket) && nonEmpty(ticket.number)) : [];
}

function uncertainTicket(ticket: FulfilledTicket): SabreUncertainTicket {
  return {
    number: ticket.number,
    ...(ticket.ticketStatusCode === undefined ? {} : { ticketStatusCode: ticket.ticketStatusCode }),
    ...(ticket.isCommitted === undefined ? {} : { isCommitted: ticket.isCommitted }),
  };
}

function uncertain(
  reason: SabreUncertainOutcomeReason,
  detail: string,
  context: { confirmationId: string; tickets?: SabreUncertainTicket[]; warnings?: SabreWarning[]; raw: unknown },
): SabreUncertainOutcomeError {
  return new SabreUncertainOutcomeError(
    `${FULFILL_TICKETS_SERVICE}: it is unknown whether the tickets were issued (${reason}: ${detail}). Check with tickets.verify before retrying.`,
    {
      operation: FULFILL_TICKETS_OPERATION,
      ...context,
      reason,
    },
  );
}

/** Sin `fieldValue`, que puede traer datos del pasajero. */
function describe(item: BookingResponseError): string {
  return nonEmpty(item.description) ? item.description : item.type;
}

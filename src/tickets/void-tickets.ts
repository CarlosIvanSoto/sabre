// Void Flight Tickets (`POST /v1/trip/orders/voidFlightTickets`): anula boletos sin cancelar la
// reserva. Ver sabre-wiki/wiki/sources/void-flight-tickets.md y ADR-031.
import {
  type CancelBookingErrorPolicy,
  type CancelBookingNotification,
  END_TRANSACTION_PROBLEM,
  INTERNAL_SERVER_TIMEOUT,
  readableDescription,
} from '../booking/cancel-booking.js';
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
} from '../booking/booking-errors.js';
import {
  type SabreBusinessError,
  type SabreError,
  type SabreGatewayError,
  SabreUncertainOutcomeError,
  type SabreUncertainOutcomeReason,
  type SabreWarning,
} from '../errors/index.js';
import { rawHooks, type SabreRawRequestCallback } from '../http/raw-request.js';
import type { SabreRawResponseCallback } from '../http/raw-response.js';
import type { RestTransport } from '../http/rest-transport.js';
import { uncertainInFlight, VERIFY_VOID } from './fulfill-tickets.js';

export const VOID_TICKETS_SERVICE = 'voidFlightTickets';
const VOID_TICKETS_OPERATION = 'tickets.void';
const PATH = '/v1/trip/orders/voidFlightTickets';
const UNABLE_TO_VOID_TICKET = 'UNABLE_TO_VOID_TICKET';
const MAX_TICKETS = 12;
/** `VoidTicketsRequest.tickets` del spec v1.33. */
const TICKET_NUMBER = /^[0-9A-Z]{13}(\/[0-9]{2})?$/;

/** What both forms of `VoidTicketsRequest` share: everything except which tickets to void. */
export interface VoidTicketsRequestBase {
  /**
   * Sin valor, Sabre aplica `HALT_ON_ERROR`: se detiene en el primer error. Con
   * `ALLOW_PARTIAL_CANCEL` sigue con los demás boletos: si faltó alguno, `status` es `partial`.
   */
  errorHandlingPolicy?: CancelBookingErrorPolicy;
  /** PCC que emitió los boletos. Sin valor, el del token. */
  targetPcc?: string;
  /** Firma del cambio en el PNR. Sabre usa `LW CANCEL API` por defecto. */
  receivedFrom?: string;
  /** `email` o `queuePlacement`, no los dos. Se envía tal cual. */
  notification?: CancelBookingNotification;
}

/** Los boletos a anular, por número. */
export interface VoidTicketsByNumberRequest extends VoidTicketsRequestBase {
  /**
   * De 1 a 12 números de 13 caracteres, todos de la misma reserva. Dos con los mismos 13
   * caracteres lanzan `TypeError` sin red, aunque cambie el sufijo `/NN`.
   */
  tickets: readonly string[];
  confirmationId?: never;
}

/** Todos los boletos de la reserva. */
export interface VoidTicketsByBookingRequest extends VoidTicketsRequestBase {
  /** Localizador del PNR u Order ID. */
  confirmationId: string;
  tickets?: never;
}

/**
 * `tickets` o `confirmationId`, **nunca los dos**: juntos, Sabre responde HTTP 200 con
 * `INVALID_FLAGS_COMBINATION` y no anula nada (CERT). El SDK lanza `TypeError` sin red.
 */
export type VoidTicketsRequest = VoidTicketsByNumberRequest | VoidTicketsByBookingRequest;

export interface VoidTicketsOptions {
  /**
   * Abortar **después** de mandar el request no deshace el void: lanza
   * `SabreUncertainOutcomeError` con `reason: 'ABORTED'` y el motivo del `signal` en `cause`, sea
   * un `AbortError`, el `TimeoutError` de `AbortSignal.timeout(ms)` o uno propio. Antes de
   * mandarlo, el motivo se propaga tal cual.
   */
  signal?: AbortSignal;
  /**
   * Timeout of each attempt, in milliseconds, response body included; overrides the client's.
   * `Infinity` disables it. Once the request was sent, a timeout does not undo the void: it throws
   * `SabreUncertainOutcomeError` with `reason: 'TRANSPORT'`, and it is never retried.
   */
  timeoutInMs?: number;
  /** Respuesta cruda del último intento HTTP: ver `SabreRawResponse`. */
  onRawResponse?: SabreRawResponseCallback;
  /** Request crudo que se mandó, sin `Authorization`: ver `SabreRawRequest`. */
  onRawRequest?: SabreRawRequestCallback;
  /** No se acepta: el void nunca se reintenta. Solo `{ maxRetries: 0 }`, o nada. */
  retry?: { maxRetries?: number };
}

/** Eco del request con los defaults de Sabre completados. */
export interface VoidTicketsRequestEcho extends VoidTicketsRequestBase {
  tickets?: string[];
  confirmationId?: string;
  voidNonElectronicTickets?: boolean;
}

/** `VoidTicketsResponse` tal cual llega de Sabre. */
export interface RawVoidTicketsResponse {
  timestamp?: string;
  request?: VoidTicketsRequestEcho;
  voidedTickets?: string[];
  errors?: BookingResponseError[];
}

/** Void con éxito: al menos un boleto anulado, y ningún error que no sea un aviso. */
export interface VoidTicketsResponse {
  timestamp?: string;
  request?: VoidTicketsRequestEcho;
  /**
   * `partial`: se anularon menos boletos que los pedidos, o Sabre avisó `UNABLE_TO_VOID_TICKET`.
   * Solo con `ALLOW_PARTIAL_CANCEL`: con `HALT_ON_ERROR`, un faltante lanza
   * `SabreUncertainOutcomeError`.
   *
   * Por `confirmationId` el SDK no sabe cuántos boletos tenía la reserva: `partial` sale solo con
   * ese aviso. Si `warnings` trae otros, `voided` **no confirma** que no faltara alguno: revisa los
   * `ticketStatusCode` con `sabre.booking.get`.
   */
  status: 'voided' | 'partial';
  /** Los boletos que se anularon. */
  voidedTickets: string[];
  /**
   * Elementos de `errors[]` con `category: WARNING`, p. ej. `UNABLE_TO_VOID_TICKET`. Un `partial`
   * puede llegar sin avisos: para saber qué faltó, compara tu lista con `voidedTickets`.
   */
  warnings: SabreWarning[];
}

export async function voidTickets(transport: RestTransport, request: VoidTicketsRequest, options: VoidTicketsOptions = {}): Promise<VoidTicketsResponse> {
  validateVoidTicketsRequest(request, options);
  let sent = false;
  let reply: SabreGatewayError | undefined;
  let body: RawVoidTicketsResponse;
  try {
    body = await transport.request<RawVoidTicketsResponse>({
      method: 'POST',
      path: PATH,
      service: VOID_TICKETS_SERVICE,
      idempotent: false,
      retry: { maxRetries: 0 },
      body: request,
      classify: (parsed) => classifyVoidTickets(parsed, request),
      beforeSend: () => {
        options.signal?.throwIfAborted();
        sent = true;
      },
      onHttpError: (error) => {
        reply = error;
      },
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.timeoutInMs === undefined ? {} : { timeoutInMs: options.timeoutInMs }),
      ...rawHooks(options, VOID_TICKETS_OPERATION),
    });
  } catch (error) {
    // Con `tickets` no hay localizador: el error lleva `confirmationId: ''` y `requestedTickets`.
    throw uncertainInFlight(error, {
      sent,
      confirmationId: request.confirmationId ?? '',
      operation: VOID_TICKETS_OPERATION,
      service: VOID_TICKETS_SERVICE,
      signal: options.signal,
      requestedTickets: request.tickets,
      reply,
    });
  }
  const { errors: _errors, ...rest } = body;
  return {
    ...rest,
    status: isIncomplete(body, request) ? 'partial' : 'voided',
    voidedTickets: voidedOf(body),
    warnings: responseErrors(body).map(warningOf),
  };
}

function validateVoidTicketsRequest(request: VoidTicketsRequest, options: VoidTicketsOptions): void {
  if (!isObject(request)) {
    throw new TypeError('sabre-client: tickets.void espera { tickets: string[] } o { confirmationId: string }');
  }
  const { tickets, confirmationId } = request as { tickets?: unknown; confirmationId?: unknown };
  if (tickets !== undefined && confirmationId !== undefined) {
    throw new TypeError('sabre-client: tickets.void no combina tickets con confirmationId');
  }
  if (tickets === undefined) {
    if (!nonEmpty(confirmationId)) {
      throw new TypeError('sabre-client: tickets.void espera { tickets: string[] } o { confirmationId: string }');
    }
  } else if (!Array.isArray(tickets) || tickets.length === 0 || tickets.length > MAX_TICKETS) {
    throw new TypeError(`sabre-client: tickets.void espera de 1 a ${MAX_TICKETS} boletos en tickets`);
  } else if (!tickets.every((ticket) => typeof ticket === 'string' && TICKET_NUMBER.test(ticket))) {
    throw new TypeError('sabre-client: tickets.void espera números de boleto de 13 caracteres, sin guiones');
  } else if (new Set(tickets.map(documentNumber)).size !== tickets.length) {
    // El segundo podría fallar con el primero ya anulado. Sin fuente de qué significa `/NN`, `A/01`
    // y `A/02` cuentan como el mismo boleto: la respuesta no permitiría saber cuál faltó.
    throw new TypeError('sabre-client: tickets.void no admite boletos repetidos en tickets (mismos 13 caracteres, aunque cambie el sufijo /NN)');
  }
  const maxRetries = options.retry?.maxRetries;
  if (maxRetries !== undefined && maxRetries !== 0) {
    throw new TypeError('sabre-client: tickets.void no se reintenta (retry.maxRetries solo puede ser 0). Verifica con booking.get antes de reintentar.');
  }
}

/**
 * Paso 3 del orden de detección, sobre un 2xx (ADR-031: la tabla de `tickets.void` y «Qué cuenta
 * como rechazo en el void»). Devuelve el error a lanzar, o `undefined` si hay boletos anulados. En
 * este orden, el mismo de `booking.cancel` con `VOID`:
 *
 * 1. `END_TRANSACTION_PROBLEM` o `INTERNAL_SERVER_TIMEOUT`, en cualquier categoría: incierto. Con
 *    `ALLOW_PARTIAL_CANCEL`, Sabre documenta estos fallos como `WARNING`.
 * 2. Con `voidedTickets`, incierto `PARTIALLY_APPLIED` si llega un error, o `SYSTEM_SLOW_DOWN` o
 *    `NO_TICKETS_VOIDED` en cualquier categoría; también si faltan boletos (`isIncomplete`) y la
 *    política no es `ALLOW_PARTIAL_CANCEL`.
 * 3. Sin `voidedTickets`, decide `voidFailureOutcome`: `SabreBusinessError` si es un rechazo, y si
 *    no, incierto. `UNABLE_TO_VOID_TICKET` solo es un rechazo si se pidió un boleto por número: con
 *    más, o por localizador, la respuesta no dice si otros se anularon.
 *
 * En los inciertos, el `SabreBusinessError` va en `cause` si lo hay.
 */
export function classifyVoidTickets(body: unknown, request: VoidTicketsRequest): SabreError | undefined {
  if (!isObject(body)) return uncertain('UNPARSEABLE', 'respuesta 2xx sin un objeto JSON', request, { raw: body });
  const response = body as RawVoidTicketsResponse;
  const items = responseErrors(response);
  const voided = voidedOf(response);
  const failure = failureOf(items, voided.length === 0);
  const context = {
    tickets: voided.map((number) => ({ number })),
    warnings: items.filter(isWarning).map(warningOf),
    raw: body,
    ...(failure === undefined ? {} : { cause: failure }),
  };

  const pending = items.find((item) => item.type === END_TRANSACTION_PROBLEM);
  if (pending !== undefined) {
    return uncertain('END_TRANSACTION_PROBLEM', readableDescription(pending.description) ?? 'Confirmation is pending', request, context);
  }
  const timeout = items.find((item) => item.type === INTERNAL_SERVER_TIMEOUT);
  if (timeout !== undefined) return uncertain('INTERNAL_SERVER_TIMEOUT', timeout.description ?? 'Sabre agotó su tiempo', request, context);

  if (voided.length > 0) {
    if (failure !== undefined) return uncertain('PARTIALLY_APPLIED', `${voided.length} boleto(s) ya anulado(s) y un error ${failure.code}`, request, context);
    if (isIncomplete(response, request) && request.errorHandlingPolicy !== 'ALLOW_PARTIAL_CANCEL') {
      return uncertain('PARTIALLY_APPLIED', `${voided.length} boleto(s) anulado(s), y faltó alguno`, request, context);
    }
    return undefined;
  }
  const outcome = voidFailureOutcome(items, { singleTicket: request.tickets?.length === 1, unreadable: hasUnreadableVoid(body) });
  if (outcome === 'rejected' && failure !== undefined) return failure;
  const codes = items.map((item) => item.type).filter(nonEmpty);
  const detail = `respuesta 2xx sin voidedTickets legibles${codes.length === 0 ? ' ni un error reconocible' : `, con ${codes.join(', ')}`}`;
  return uncertain(outcome === 'rejected' ? 'UNPARSEABLE' : outcome, detail, request, context);
}

/**
 * El `SabreBusinessError` de la respuesta, si trae un fallo. Cuentan los errores que no son aviso y,
 * en cualquier categoría, `SYSTEM_SLOW_DOWN` y lo que dice que no se hizo nada: esos dos van de
 * principal, en ese orden. Si no se anuló nada, cuenta también el aviso `UNABLE_TO_VOID_TICKET`.
 */
function failureOf(items: readonly BookingResponseError[], nothingVoided: boolean): SabreBusinessError | undefined {
  const failed = items.filter((item) => !isWarning(item) || isNothingDone(item) || item.type === SYSTEM_SLOW_DOWN);
  const lead =
    failed.find((item) => item.type === SYSTEM_SLOW_DOWN) ??
    failed.find(isNothingDone) ??
    failed[0] ??
    (nothingVoided ? items.find((item) => item.type === UNABLE_TO_VOID_TICKET) : undefined);
  if (lead === undefined) return undefined;
  return toBusinessError(VOID_TICKETS_SERVICE, lead, {
    warnings: items.filter((item) => item !== lead && !failed.includes(item)).map(warningOf),
    errors: failed.filter((item) => item !== lead).map((item) => toBusinessError(VOID_TICKETS_SERVICE, item)),
  });
}

/**
 * ¿Faltan boletos por anular? Un `UNABLE_TO_VOID_TICKET` siempre dice que sí. Con `tickets` se
 * compara además la lista; con `confirmationId` el SDK no sabe cuántos tenía la reserva.
 */
function isIncomplete(body: RawVoidTicketsResponse, request: VoidTicketsRequest): boolean {
  if (responseErrors(body).some((item) => item.type === UNABLE_TO_VOID_TICKET)) return true;
  if (request.tickets === undefined) return false;
  const voided = new Set(voidedOf(body).map(documentNumber));
  return request.tickets.some((ticket) => !voided.has(documentNumber(ticket)));
}

/** Los 13 caracteres del documento: el request admite `/NN`, y la respuesta, `/` y `-`. */
function documentNumber(ticket: string): string {
  return ticket.replace(/[/-]/g, '').slice(0, 13);
}

function voidedOf(body: RawVoidTicketsResponse): string[] {
  return Array.isArray(body.voidedTickets) ? body.voidedTickets.filter(nonEmpty) : [];
}

function warningOf(item: BookingResponseError): SabreWarning {
  return toWarning(VOID_TICKETS_SERVICE, item, item.type === END_TRANSACTION_PROBLEM ? readableDescription(item.description) : item.description);
}

function uncertain(
  reason: SabreUncertainOutcomeReason,
  detail: string,
  request: VoidTicketsRequest,
  context: { tickets?: Array<{ number: string }>; warnings?: SabreWarning[]; raw: unknown; cause?: unknown },
): SabreUncertainOutcomeError {
  return new SabreUncertainOutcomeError(
    `${VOID_TICKETS_SERVICE}: no se sabe si el void se hizo completo (${reason}: ${detail}). Verifica con ${VERIFY_VOID} antes de reintentar.`,
    {
      operation: VOID_TICKETS_OPERATION,
      confirmationId: request.confirmationId ?? '',
      ...(request.tickets === undefined ? {} : { requestedTickets: request.tickets }),
      ...context,
      reason,
    },
  );
}

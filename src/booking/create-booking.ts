// Create Booking (`POST /v1/trip/orders/createBooking`).
// Ver sabre-wiki/wiki/entities/booking-management-api.md y
// ADR-011 (éxito parcial de Create Booking).
import { type SabreBusinessError, SabreError, type SabreWarning } from '../errors/index.js';
import type { SabreRawResponseCallback } from '../http/raw-response.js';
import type { RestTransport } from '../http/rest-transport.js';
import { type BookingResponseError, isObject, isWarning, nonEmpty, responseErrors, toBusinessError, toWarning } from './booking-errors.js';
import type { Booking } from './booking-types.js';
import type { CreateBookingRequest } from './create-booking-request.js';
import { pricedSeatsOf } from './flight-details.js';
import { rawHooks, type SabreRawRequestCallback } from '../http/raw-request.js';

export const CREATE_BOOKING_SERVICE = 'createBooking';
const PATH = '/v1/trip/orders/createBooking';
/** Aviso cuyo `description` trae el `confirmationId` de una reserva que sí se creó. */
const UNABLE_TO_RETRIEVE_BOOKING = 'UNABLE_TO_RETRIEVE_BOOKING';

export interface CreateBookingOptions {
  signal?: AbortSignal;
  /**
   * Timeout of each attempt, in milliseconds, response body included; overrides the client's.
   * `Infinity` disables it. A timeout throws `SabreGatewayError` with `retryable: false`: the
   * booking may have been created, so check before creating it again.
   */
  timeoutInMs?: number;
  /** Raw response of the last HTTP attempt. The body carries PII: see `SabreRawResponse`. */
  onRawResponse?: SabreRawResponseCallback;
  /** Raw request of the last attempt that was sent, without `Authorization`. It carries PII: see `SabreRawRequest`. */
  onRawRequest?: SabreRawRequestCallback;
}

/** Elemento de `errors[]` de Create Booking. */
export type CreateBookingResponseError = BookingResponseError;

/** `Booking` del spec v1.33, tipado completo (#158): ver `booking-types.ts`. */
export type { Booking };

/** `CreateBookingResponse` tal cual llega de Sabre. */
export interface RawCreateBookingResponse {
  timestamp?: string;
  confirmationId?: string;
  booking?: Booking;
  errors?: CreateBookingResponseError[];
  request?: CreateBookingRequest;
}

/**
 * Created booking. If Sabre created it with warnings or non-fatal errors (e.g. with
 * `errorHandlingPolicy: DO_NOT_HALT_ON_*`), nothing is thrown: they are attached here.
 */
export interface CreateBookingResponse {
  /** PNR locator. */
  confirmationId: string;
  timestamp?: string;
  /** Missing, e.g., with the `UNABLE_TO_RETRIEVE_BOOKING` warning. */
  booking?: Booking;
  /** Copy of the request that was sent, if Sabre returns it. */
  request?: CreateBookingRequest;
  /** Items of `errors[]` with `category: WARNING`. */
  warnings: SabreWarning[];
  /** Items of `errors[]` in other categories that did not prevent the booking from being created. */
  errors: SabreBusinessError[];
}

/**
 * Create Booking: escritura no idempotente, sin reintento automático. Solo el reintento
 * reactivo ante 401, que el gateway rechaza antes de llegar al proveedor.
 */
export async function createBooking(
  transport: RestTransport,
  request: CreateBookingRequest,
  options: CreateBookingOptions = {},
): Promise<CreateBookingResponse> {
  validateCreateBookingRequest(request);
  // Decidido en #62: un asiento con precio solo se avisa; la reserva se envía igual.
  for (const seat of pricedSeatsOf(request.flightDetails)) {
    transport.log.emit('warn', 'sabre.booking.seat.priced', { service: CREATE_BOOKING_SERVICE, ...seat });
  }
  const body = await transport.request<RawCreateBookingResponse>({
    method: 'POST',
    path: PATH,
    service: CREATE_BOOKING_SERVICE,
    idempotent: false,
    body: request,
    classify: classifyCreateBooking,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.timeoutInMs === undefined ? {} : { timeoutInMs: options.timeoutInMs }),
    ...rawHooks(options, 'booking.create'),
  });
  return toCreateBookingResponse(body);
}

/**
 * Reglas de la API que Sabre rechaza seguro, iguales para todas las agencias:
 * `FUTURE_TICKETING` sin `futureTicketingPolicy` vuelve como `MANDATORY_DATA_MISSING`. Solo se
 * revisa que la policy esté, no su contenido; los valores de la agencia van tal cual.
 */
function validateCreateBookingRequest(request: CreateBookingRequest): void {
  if (typeof request !== 'object' || request === null) {
    throw new TypeError('sabre-client: booking.create expects a CreateBookingRequest object');
  }
  const agency = request.agency;
  if (agency?.ticketingPolicy === 'FUTURE_TICKETING' && agency.futureTicketingPolicy === undefined) {
    throw new TypeError('sabre-client: booking.create with agency.ticketingPolicy FUTURE_TICKETING needs agency.futureTicketingPolicy');
  }
  // `BookGenericSeat.travelerIndex` es 1-based sobre `travelers[]`.
  const travelers = Array.isArray(request.travelers) ? request.travelers.length : 0;
  for (const flight of request.flightDetails?.flights ?? []) {
    for (const seat of flight.seats ?? []) {
      if (seat.travelerIndex < 1 || seat.travelerIndex > travelers) {
        throw new TypeError(`sabre-client: booking.create with a seat for traveler ${seat.travelerIndex}, and travelers has ${travelers}`);
      }
    }
  }
}

/**
 * Paso 3 del orden de detección. Lo que decide si se lanza es si la reserva se creó, no la
 * categoría de `errors[]`:
 *
 * - Hay reserva (`confirmationId`, `booking.bookingId` o el aviso `UNABLE_TO_RETRIEVE_BOOKING`
 *   con el localizador en el `description`): no hay error, `toCreateBookingResponse` adjunta
 *   avisos y errores al resultado.
 * - No hay reserva: `SabreBusinessError` con el primer error que no sea `WARNING`, y los
 *   avisos adjuntos.
 */
export function classifyCreateBooking(body: unknown): SabreError | undefined {
  if (!isObject(body)) {
    return new SabreError(`${CREATE_BOOKING_SERVICE}: malformed response, expected an object`, {
      retryable: false,
      raw: body,
    });
  }
  const response = body as RawCreateBookingResponse;
  if (confirmationIdOf(response) !== undefined) return undefined;

  // La reserva existe pero no hay localizador que devolver: no es un "no se creó".
  if (reservationWithoutId(response)) {
    return new SabreError(`${CREATE_BOOKING_SERVICE}: Sabre reports that the booking was created, but did not return its confirmationId`, {
      retryable: false,
      raw: body,
    });
  }
  const items = responseErrors(response);
  const fatal = items.find((item) => !isWarning(item));
  if (fatal !== undefined) return toBusinessError(CREATE_BOOKING_SERVICE, fatal, { warnings: items.filter(isWarning).map(warningOf) });
  return new SabreError(`${CREATE_BOOKING_SERVICE}: malformed response, without confirmationId or fatal errors`, {
    retryable: false,
    raw: body,
  });
}

/** Solo para respuestas con reserva (ver `classifyCreateBooking`). */
function toCreateBookingResponse(body: RawCreateBookingResponse): CreateBookingResponse {
  const items = responseErrors(body);
  return {
    confirmationId: confirmationIdOf(body)!,
    ...(body.timestamp === undefined ? {} : { timestamp: body.timestamp }),
    ...(body.booking === undefined ? {} : { booking: body.booking }),
    ...(body.request === undefined ? {} : { request: body.request }),
    warnings: items.filter(isWarning).map(warningOf),
    errors: items.filter((item) => !isWarning(item)).map((item) => toBusinessError(CREATE_BOOKING_SERVICE, item)),
  };
}

function confirmationIdOf(response: RawCreateBookingResponse): string | undefined {
  if (nonEmpty(response.confirmationId)) return response.confirmationId;
  if (nonEmpty(response.booking?.bookingId)) return response.booking.bookingId;
  const notRetrieved = responseErrors(response).find((item) => item.type === UNABLE_TO_RETRIEVE_BOOKING);
  return notRetrieved === undefined ? undefined : locatorIn(notRetrieved.description);
}

function reservationWithoutId(response: RawCreateBookingResponse): boolean {
  return response.booking !== undefined || responseErrors(response).some((item) => item.type === UNABLE_TO_RETRIEVE_BOOKING);
}

/**
 * El catálogo documenta el description como `Booking was created successfully but could not
 * be retrieved. (confirmationId)`. Se prefiere el valor entre paréntesis.
 */
function locatorIn(description: string | undefined): string | undefined {
  if (description === undefined) return undefined;
  return /\(([A-Z0-9]{6,})\)/.exec(description)?.[1] ?? /\b([A-Z0-9]{6,})\b/.exec(description)?.[1];
}

function warningOf(item: BookingResponseError): SabreWarning {
  return toWarning(CREATE_BOOKING_SERVICE, item);
}

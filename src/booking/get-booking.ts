// Get Booking (`POST /v1/trip/orders/getBooking`).
// Ver ADR-014 y sabre-wiki/wiki/sources/get-booking.md.
import { type SabreBusinessError, SabreError, type SabreWarning } from '../errors/index.js';
import type { SabreRawResponseCallback } from '../http/raw-response.js';
import type { RestTransport } from '../http/rest-transport.js';
import { utcTimestamp } from '../http/utc-timestamp.js';
import { type BookingResponseError, isObject, isWarning, nonEmpty, responseErrors, toBusinessError, toWarning } from './booking-errors.js';
import type { Booking } from './create-booking.js';
import { rawHooks, type SabreRawRequestCallback } from '../http/raw-request.js';

export const GET_BOOKING_SERVICE = 'getBooking';
const PATH = '/v1/trip/orders/getBooking';
/** Fallos de sistema que Sabre puede resolver al repetir la lectura (decidido en #39). */
const RETRYABLE_TYPES = new Set(['INTERNAL_SERVER_TIMEOUT', 'DOWNLINE_SERVICE_FAILURE']);

/** Sections of the response (`ReturnOnlyEnum`). They also avoid downline calls by Sabre. */
export type GetBookingReturnOnly =
  | 'FLIGHTS'
  | 'FLIGHT_PENALTY'
  | 'BAGGAGE_POLICY'
  | 'JOURNEYS'
  | 'HOTELS'
  | 'HOTEL_ADDRESS'
  | 'CARS'
  | 'CAR_RENTAL_ADDRESS'
  | 'CAR_RENTAL_PENALTY'
  | 'TRAINS'
  | 'CRUISES'
  | 'ALL_SEGMENTS'
  | 'TRAVELERS'
  | 'TICKETS'
  | 'PAYMENTS'
  | 'PENALTIES'
  | 'REMARKS'
  | 'IS_CANCELABLE'
  | 'IS_TICKETED'
  | 'CONTACT_INFO'
  | 'OTHER_SERVICES'
  | 'SPECIAL_SERVICES'
  | 'FARES'
  | 'CREATION_DETAILS'
  | 'ANCILLARIES'
  | 'FORMS_OF_PAYMENT'
  | 'RETENTION_DATE'
  | 'ACCOUNTING_ITEMS'
  | 'NON_ELECTRONIC_TICKETS'
  | 'TRAVELERS_EMPLOYERS'
  | 'PROFILES';

/** `BookingSourceEnum`. Default: `SABRE`. */
export type BookingSource = 'SABRE' | 'SABRE_ORDER';

/** `ExtraFeatures` in the spec (includes `CommonExtraFeatures`). */
export interface GetBookingExtraFeatures {
  /** NDC only. Default: `true`. */
  returnEmptySeatObjects?: boolean;
  /** Default: `false`; slower. */
  forceHotelUpdate?: boolean;
  returnFrequentRenter?: boolean;
  returnWalletFormsOfPayment?: boolean;
  returnFiscalId?: boolean;
}

/** `GetBookingRequest` in the v1.33 spec. */
export interface GetBookingRequest {
  /** PNR locator or Order ID (`^[A-Z0-9]{6,}$`). The only required field. */
  confirmationId: string;
  bookingSource?: BookingSource;
  /** Context change (`^[A-Z0-9]{3,4}$`). */
  targetPcc?: string;
  /** Extra validation: if it does not match the PNR, Sabre answers `UNAUTHORIZED_ACCESS`. */
  surname?: string;
  /** According to the spec, Sabre does not use them; only `surname`. */
  givenName?: string;
  middleName?: string;
  /** Empty or missing: the whole booking. */
  returnOnly?: GetBookingReturnOnly[];
  extraFeatures?: GetBookingExtraFeatures;
  /** Requires the `CCVIEW` keyword in the EPR. */
  unmaskPaymentCardNumbers?: boolean;
}

export interface GetBookingOptions {
  signal?: AbortSignal;
  /**
   * Timeout of each attempt, in milliseconds, response body included; overrides the client's.
   * `Infinity` disables it.
   */
  timeoutInMs?: number;
  /** Raw response of the last HTTP attempt. The body carries PII: see `SabreRawResponse`. */
  onRawResponse?: SabreRawResponseCallback;
  /** Raw request of the last attempt that was sent, without `Authorization`. It carries PII: see `SabreRawRequest`. */
  onRawRequest?: SabreRawRequestCallback;
}

/** `GetBookingResponse` tal cual llega de Sabre: el `Booking` va en el primer nivel. */
export interface RawGetBookingResponse extends Booking {
  timestamp?: string;
  bookingSignature?: string;
  request?: GetBookingRequest;
  errors?: BookingResponseError[];
}

/**
 * The booking as read, with the `Booking` at the top level exactly as Sabre defines it (it is not
 * normalized against Create or Cancel, which nest it in `booking`). `errors[]` of the original is
 * replaced by the SDK's errors.
 */
export interface GetBookingResponse extends Booking {
  bookingId: string;
  /** Sabre's `timestamp` exactly as it arrived: UTC, usually without `Z`. */
  timestamp?: string;
  /**
   * `timestamp` in ISO 8601 UTC (`"2026-11-06T17:34:16Z"`), like the `respondedAt` of the SOAP
   * responses. If Sabre sends it with an explicit zone, that zone is kept. Missing if Sabre does
   * not send it or if it is not recognized as a date and time.
   */
  respondedAt?: string;
  /** Only present if Sabre built the booking without errors. Modify Booking uses it. */
  bookingSignature?: string;
  /** Copy of the request that was sent, if Sabre returns it. */
  request?: GetBookingRequest;
  /**
   * Items of `errors[]` with `category: WARNING`. In a PNR without issued tickets,
   * `RESOURCE_UNAVAILABLE` for missing fare rules is normal.
   */
  warnings: SabreWarning[];
  /**
   * Items of `errors[]` in other categories that came along with the booking, e.g.
   * `UNAUTHORIZED_ACCESS` from a downline service: sections are missing, but the booking exists.
   */
  errors: SabreBusinessError[];
}

/**
 * Get Booking: lectura idempotente. Los 429/5xx de gateway se reintentan con la política
 * genérica, y también `INTERNAL_SERVER_TIMEOUT` y `DOWNLINE_SERVICE_FAILURE`.
 */
export async function getBooking(transport: RestTransport, request: GetBookingRequest, options: GetBookingOptions = {}): Promise<GetBookingResponse> {
  if (!isObject(request) || !nonEmpty(request.confirmationId)) {
    throw new TypeError('sabre-client: booking.get expects { confirmationId: string, ... }');
  }
  const body = await transport.request<RawGetBookingResponse>({
    method: 'POST',
    path: PATH,
    service: GET_BOOKING_SERVICE,
    idempotent: true,
    body: request,
    classify: classifyGetBooking,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.timeoutInMs === undefined ? {} : { timeoutInMs: options.timeoutInMs }),
    ...rawHooks(options, 'booking.get'),
  });
  return toGetBookingResponse(body);
}

/**
 * Paso 3 del orden de detección. Lo que decide si se lanza es si hay reserva (`bookingId`):
 *
 * - Hay reserva: no hay error; `toGetBookingResponse` adjunta avisos y errores al resultado.
 * - No hay reserva: `SabreBusinessError` con el primer error que no sea `WARNING` (p. ej.
 *   `BOOKING_NOT_FOUND` o `UNAUTHORIZED_ACCESS`), y los avisos adjuntos.
 */
export function classifyGetBooking(body: unknown): SabreError | undefined {
  if (!isObject(body)) {
    return new SabreError(`${GET_BOOKING_SERVICE}: malformed response, expected an object`, {
      retryable: false,
      raw: body,
    });
  }
  const response = body as RawGetBookingResponse;
  if (nonEmpty(response.bookingId)) return undefined;

  const items = responseErrors(response);
  const fatal = items.find((item) => !isWarning(item));
  if (fatal !== undefined) return errorOf(fatal, items.filter(isWarning).map(warningOf));
  return new SabreError(`${GET_BOOKING_SERVICE}: malformed response, without bookingId or fatal errors`, {
    retryable: false,
    raw: body,
  });
}

/** Solo para respuestas con reserva (ver `classifyGetBooking`). */
function toGetBookingResponse(body: RawGetBookingResponse): GetBookingResponse {
  const items = responseErrors(body);
  const respondedAt = utcTimestamp(body.timestamp);
  return {
    ...body,
    ...(respondedAt === undefined ? {} : { respondedAt }),
    bookingId: body.bookingId!,
    warnings: items.filter(isWarning).map(warningOf),
    errors: items.filter((item) => !isWarning(item)).map((item) => errorOf(item, [])),
  };
}

function warningOf(item: BookingResponseError): SabreWarning {
  return toWarning(GET_BOOKING_SERVICE, item);
}

function errorOf(item: BookingResponseError, warnings: SabreWarning[]): SabreBusinessError {
  return toBusinessError(GET_BOOKING_SERVICE, item, { warnings, retryable: RETRYABLE_TYPES.has(item.type) });
}

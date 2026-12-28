// Get Seats v3 (`POST /v3/offers/getseats/...`).
// Ver sabre-wiki/wiki/entities/get-seats.md y ADR-017.
import { isObject, nonEmpty, toBusinessError, toWarning } from '../booking/booking-errors.js';
import { type SabreBusinessError, SabreError, type SabreWarning } from '../errors/index.js';
import type { RestTransport } from '../http/rest-transport.js';
import type { RequestOptions } from './bargain-finder-max.js';
import { rawHooks } from '../http/raw-request.js';

/** `service` de errores y logs; distinto por endpoint para que no quede oculto (ADR-017, opción C). */
export const GET_SEATS_BY_PAYLOAD_SERVICE = 'getSeatsByPayload';
const BY_PAYLOAD_PATH = '/v3/offers/getseats/byReservationPayload';
export const GET_SEATS_BY_PNR_LOCATOR_SERVICE = 'getSeatsByPnrLocator';
const BY_PNR_LOCATOR_PATH = '/v3/offers/getseats/byPnrLocator';
/** Campos del payload que no pueden ir junto con `pnrLocator`. */
const PAYLOAD_FIELDS = ['segments', 'passengers', 'returnSeatMapsOnlyForSegmentRefs'] as const;

// ─── Request ────────────────────────────────────────────────────────────────

/** `KeyValuePair` in the spec. */
export interface SeatKeyValuePair {
  key: string;
  value: string;
}

/** `LoyaltyProgramAccount` in the spec. */
export interface SeatLoyaltyProgramAccount {
  airlineCode?: string;
  accountNumber?: string;
  programName?: string;
}

/** `SegmentBase` in the spec. Dates in `YYYY-MM-DD` and times in `HH:MM`, local to the airport. */
export interface SeatSegment {
  /** Identifies the segment within the message (`IdType`: `^[a-zA-Z_][a-zA-Z0-9_\-.]*$`). */
  id: string;
  bookingAirlineCode: string;
  bookingFlightNumber: number;
  departureAirportCode: string;
  arrivalAirportCode: string;
  departureDate: string;
  bookingClassCode: string;
  departureTime?: string;
  arrivalDate?: string;
  arrivalTime?: string;
  operatingAirlineCode?: string;
  operatingFlightNumber?: number;
  operatingBookingClassCode?: string;
  cabinCode?: string;
}

/** `SegmentPayloadRq` in the spec. */
export interface SeatSegmentPayloadRq extends SeatSegment {
  /** Whether the segment has the `/RCRQ` tag. */
  hasRecordCreateTag?: boolean;
}

/** `FareSegmentAssociation` in the spec. */
export interface SeatFareSegmentAssociation {
  segmentRef: string;
  fareComponentRef: string;
}

/** `SpecialServiceRequest` in the spec. */
export interface SeatSpecialServiceRequest {
  codes: string[];
  segmentRef?: string;
}

/** `PassengerBase` in the spec. */
export interface SeatPassenger {
  id: string;
  passengerType?: string;
  givenName?: string;
  surname?: string;
  loyaltyProgramAccounts?: SeatLoyaltyProgramAccount[];
}

/** `PassengerPayloadRq` in the spec. */
export interface SeatPassengerPayloadRq extends SeatPassenger {
  fareSegmentAssociation?: SeatFareSegmentAssociation[];
  specialServiceRequests?: SeatSpecialServiceRequest[];
  /** Passenger with an infant without a seat. Default: `false`. */
  isAccompaniedByInfant?: boolean;
  customAttributes?: SeatKeyValuePair[];
}

/** `FareDetail` in the spec. */
export interface SeatFareDetail {
  fareType?: string;
  fareTariff?: string;
  fareRule?: string;
  fareIndicator?: number;
  fareTypeBitmap?: string;
  hasPrivateTariff?: boolean;
}

/** `FareComponent` in the spec. */
export interface SeatFareComponent {
  fareComponentId: string;
  fareBasis: string;
  governingCarrier?: string;
  /** Number as a string, e.g. `'500.00'`. Requires `totalPriceCurrencyCode`. */
  totalPrice?: string;
  totalPriceCurrencyCode?: string;
  brandCode?: string;
  fareDetail?: SeatFareDetail;
}

/** `SeatAvailabilityByPayloadRq` in the 3.0 spec: the reservation built by hand. */
export interface SeatAvailabilityByPayloadRq {
  /** `id` of the segments to get maps for. */
  returnSeatMapsOnlyForSegmentRefs: string[];
  segments: SeatSegmentPayloadRq[];
  passengers: SeatPassengerPayloadRq[];
  returnSeatOffersOnlyForPassengerRefs?: string[];
  fareComponents?: SeatFareComponent[];
  /** ISO 4217. If missing, Sabre chooses it based on other factors. */
  currencyCode?: string;
  /** `true`: check-in map; `false`: booking map. */
  isCheckinMode?: boolean;
  customAttributes?: SeatKeyValuePair[];
}

/**
 * `SeatAvailabilityByPnrLocatorRq` in the 3.0 spec: a PNR that already exists. Sabre reads it
 * statelessly, so it does not see uncommitted changes.
 */
export interface SeatAvailabilityByPnrLocatorRq {
  /** PNR locator (`^[A-Z]{6}$`). */
  pnrLocator: string;
  /** Segment IDs of the PNR to get maps for. */
  returnSeatMapsOnlyForSegmentIds?: string[];
  /** Name reference numbers of the PNR, e.g. `'01.01'`. */
  returnSeatOffersOnlyForPassengerNameReferenceNumbers?: string[];
  currencyCode?: string;
  isCheckinMode?: boolean;
  customAttributes?: SeatKeyValuePair[];
}

/**
 * Input of `sabre.air.getSeats`: with `pnrLocator` it goes to `byPnrLocator`; without it, to
 * `byReservationPayload`.
 */
export type GetSeatsRequest = SeatAvailabilityByPayloadRq | SeatAvailabilityByPnrLocatorRq;

// ─── Response ───────────────────────────────────────────────────────────────

/** `FlightLeg` in the spec. */
export interface SeatFlightLeg {
  id: string;
  departureAirportCode: string;
  arrivalAirportCode: string;
  departureScheduledDateTime?: string;
  aircraftCode?: string;
}

/** `SegmentRs` in the spec. */
export interface SeatSegmentRs extends SeatSegment {
  isChangeOfGauge?: boolean;
  flightLegs?: SeatFlightLeg[];
  /**
   * The segment in the reservation (e.g. `"10"`). It matches `flights[].itemId` and
   * `allSegments[].id` of Get Booking, so it can be used to match the map with the reservation. It
   * is not in the 3.0 spec: it comes in `byPnrLocator` (CERT, 2026-11-04, sabre-playground #11).
   */
  reservationSegmentId?: string;
}

/** `PassengerRs` in the spec. */
export type SeatPassengerRs = SeatPassenger;

/** `TaxType` in the spec. */
export interface SeatTax {
  taxAmount?: number | string;
  taxCode?: string;
  description?: string;
}

/**
 * `PriceBreakdown` in the spec, in the currency of the `PriceDefinition`. The spec says string, but
 * in production the amounts came as numbers (`1200`): either one is accepted.
 */
export interface SeatPriceBreakdown {
  /** Taxes included. */
  amount: number | string;
  amountWithoutTaxes?: number | string;
  taxesTotal?: number | string;
  taxes?: SeatTax[];
  isTaxExempt?: boolean;
}

/** `PriceDefinition` in the spec. */
export interface SeatPriceDefinition {
  id: string;
  currencyCode: string;
  totalPrice: SeatPriceBreakdown;
  referenceBasePrice?: SeatPriceBreakdown;
}

/** `OfferItemDetails` in the spec. */
export interface SeatOfferItemDetails {
  serviceDefinitionRef: string;
  /** `id` of a `PriceDefinition` in the same message: the price of the seat is there. */
  priceDefinitionRef?: string;
  segmentRefs: string[];
  passengerRefs: string[];
  refundableReissuableIndicator?: 'Yes' | 'No' | 'Reuse';
  isInterlineable?: boolean;
  sectorPortionIndicator?: 'Sector' | 'Portion' | 'Journey';
  feeApplicationMethod?: string;
  purchaseByDateTime?: string;
  annotations?: SeatKeyValuePair[];
}

/** `OfferItem` in the spec: bookable item assigned to seats. */
export interface SeatOfferItem extends SeatOfferItemDetails {
  id: string;
}

/** `DisplayOnlyItem` in the spec: informational item only. */
export interface SeatDisplayOnlyItem extends SeatOfferItemDetails {
  id: string;
  displayOnlyReason?: 'Unavailable' | 'Unable To Book' | 'Restricted' | 'Unknown';
  displayOnlySource?: string;
  displayOnlyReasonDetails?: SeatKeyValuePair[];
}

/** `ServiceDefinition` in the spec. */
export interface SeatServiceDefinition {
  id: string;
  serviceCode?: string;
  airlineCode?: string;
  commercialName?: string;
  /** ATPCO group code. */
  groupCode?: string;
  emdType?: 'Standalone' | 'Flight Coupon Associated' | 'Standalone Ticket Associated' | 'Other Than Emd' | 'Eticket';
  emdTypeCode?: number;
  specialServiceCode?: string;
  reasonForIssuance?: string;
  reasonForIssuanceCode?: string;
  isCommissionable?: boolean;
  isFeeGuaranteed?: boolean;
}

/** `SeatCharacteristic` / `RowCharacteristic` in the spec (PADIS 9825). */
export interface SeatCharacteristic {
  code: string;
  description?: string;
}

/** `SeatType` in the spec. The seat number is the `row` of the row plus `column`. */
export interface Seat {
  column: string;
  /** PADIS 9865: `F` free, `O` occupied, … */
  occupationStatusCode?: string;
  characteristics?: SeatCharacteristic[];
  isOperative?: boolean;
  /** Bookable items (`offerItems[].id`) of the seat. */
  offerItemRefIds?: string[];
  /** Informational-only items (`displayOnlyItems[].id`) of the seat. */
  displayOnlyItemRefIds?: string[];
}

/** `SeatRow` in the spec. */
export interface SeatRow {
  row: number;
  characteristics?: SeatCharacteristic[];
  seats: Seat[];
}

/** `CabinLayoutRowPosition` in the spec. */
export interface SeatCabinRowPosition {
  firstRow: number;
  lastRow: number;
}

/** `Facility` in the spec. */
export interface SeatCabinFacility {
  firstRow: number;
  lastRow: number;
  columnIds?: string[];
  orientationCode: string;
  positionCodes: string[];
  facilityTypeCode: string;
}

/**
 * An aisle of the cabin: which rows and which columns it is between (e.g. `leftFromColumn: "D"`,
 * `rightFromColumn: "C"`). It is not in the 3.0 spec: it comes in `byPnrLocator` and in
 * `byReservationPayload`, in CERT and in production.
 */
export interface SeatCabinAisle {
  firstRow: number;
  lastRow: number;
  leftFromColumn: string;
  rightFromColumn: string;
}

/** `CabinLayoutType` in the spec, plus `aisles`, which the spec does not have. */
export interface SeatCabinLayout {
  columns: Array<{ id: string; position?: string[] }>;
  rows: SeatCabinRowPosition;
  wingRowPosition?: SeatCabinRowPosition[];
  exitRowPosition?: SeatCabinRowPosition[];
  seatCount?: number;
  authorizedSeatCount?: number;
  missingRowNumbers?: number[];
  missingSeats?: string[];
  facilities?: SeatCabinFacility[];
  deckCode?: string;
  /** The aisles. Not in the 3.0 spec (see `SeatCabinAisle`). */
  aisles?: SeatCabinAisle[];
}

/** `CabinCompartment` in the spec. */
export interface SeatCabinCompartment {
  firstRow?: number;
  lastRow?: number;
  columnIds?: string[];
  cabinCode?: string;
  cabinName?: string;
  cabinLayout?: SeatCabinLayout;
  seatRows?: SeatRow[];
}

/** `SeatMap` in the spec. */
export interface SeatMap {
  /** `id` of the segment, from the request or from `segments[]` in the response. */
  segmentRef: string;
  /**
   * `id` of one of the segment's `flightLegs[]`. On a direct flight, `byPnrLocator` sends it as
   * `null` and `byReservationPayload` does not send it (CERT, 2026-11-04, sabre-playground #11).
   */
  flightLegRef?: string | null;
  cabinCompartments?: SeatCabinCompartment[];
}

/** `SeatAvailabilityResponse` in the 3.0 spec. */
export interface SeatAvailabilityResponse {
  /** Only `seatOffers` (NDC) uses it; with ATPCO the seat is booked by number. */
  offerId?: string;
  offerExpirationDateTime?: string;
  segments: SeatSegmentRs[];
  passengers: SeatPassengerRs[];
  serviceDefinitions: SeatServiceDefinition[];
  priceDefinitions?: SeatPriceDefinition[];
  offerItems: SeatOfferItem[];
  displayOnlyItems?: SeatDisplayOnlyItem[];
  seatMaps: SeatMap[];
}

/** `Error` / `Warning` del spec: la misma forma que los de Booking Management. */
export interface SeatAvailabilityIssue {
  category: string;
  type: string;
  description?: string;
  fieldName?: string;
  fieldPath?: string;
  /** Puede traer datos del request: no se copia a los errores del SDK. */
  fieldValue?: string;
}

/** `SeatAvailabilityRs` tal cual llega de Sabre. */
export interface RawSeatAvailabilityRs {
  response?: SeatAvailabilityResponse;
  errors?: SeatAvailabilityIssue[];
  warnings?: SeatAvailabilityIssue[];
}

/**
 * Result of `sabre.air.getSeats`: the `SeatAvailabilityRs` in the spec with `errors[]` and
 * `warnings[]` replaced by those of the SDK.
 */
export interface GetSeatsResponse {
  response: SeatAvailabilityResponse;
  /** `warnings[]` from Sabre. They are never thrown. */
  warnings: SabreWarning[];
  /** `errors[]` that came along with a `response`: the map exists, but something may be missing. */
  errors: SabreBusinessError[];
}

// ─── Operación ──────────────────────────────────────────────────────────────

/**
 * Get Seats: una sola función que elige el endpoint según si el request trae `pnrLocator`
 * (opción C de ADR-017). Lectura: se puede reintentar.
 */
export async function getSeats(transport: RestTransport, request: GetSeatsRequest, options: RequestOptions = {}): Promise<GetSeatsResponse> {
  if (!isObject(request)) {
    throw new TypeError('sabre-client: air.getSeats expects an object');
  }
  if ('pnrLocator' in request) {
    // Una mezcla nunca cae en silencio en un endpoint (ADR-017, opción C).
    if (!nonEmpty(request.pnrLocator)) {
      throw new TypeError('sabre-client: air.getSeats with an empty pnrLocator');
    }
    const mixed = PAYLOAD_FIELDS.filter((field) => field in request);
    if (mixed.length > 0) {
      throw new TypeError(`sabre-client: air.getSeats with pnrLocator does not accept ${mixed.join(', ')}`);
    }
    return send(transport, BY_PNR_LOCATOR_PATH, GET_SEATS_BY_PNR_LOCATOR_SERVICE, request, options);
  }
  if (!Array.isArray(request.segments) || !Array.isArray(request.passengers)) {
    throw new TypeError('sabre-client: air.getSeats expects { segments: [...], passengers: [...], ... } or { pnrLocator }');
  }
  return send(transport, BY_PAYLOAD_PATH, GET_SEATS_BY_PAYLOAD_SERVICE, request, options);
}

async function send(transport: RestTransport, path: string, service: string, request: GetSeatsRequest, options: RequestOptions): Promise<GetSeatsResponse> {
  const body = await transport.request<RawSeatAvailabilityRs>({
    method: 'POST',
    path,
    service,
    idempotent: true,
    body: request,
    classify: (raw) => classifyGetSeats(raw, service),
    ...(options.retry === undefined ? {} : { retry: options.retry }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.timeoutInMs === undefined ? {} : { timeoutInMs: options.timeoutInMs }),
    ...rawHooks(options, `air.${service}`),
  });
  return {
    response: body.response!,
    warnings: issues(body.warnings).map((item) => toWarning(service, item)),
    errors: issues(body.errors).map((item) => toBusinessError(service, item)),
  };
}

/**
 * Paso 3 del orden de detección, con la política para servicios sin catálogo
 * (ADR-011): lo que decide si se lanza es si hay
 * `response`.
 *
 * - Hay `response`: no hay error; `errors[]` y `warnings[]` van adjuntos al resultado.
 * - No hay `response`: `SabreBusinessError` con el primer elemento de `errors[]`, y el resto
 *   de los errores y los `warnings[]` adjuntos. Sin catálogo, nada es reintentable.
 */
export function classifyGetSeats(body: unknown, service: string): SabreError | undefined {
  if (!isObject(body)) {
    return new SabreError(`${service}: malformed response, expected an object`, { retryable: false, raw: body });
  }
  const rs = body as RawSeatAvailabilityRs;
  if (isObject(rs.response)) return undefined;

  const [first, ...rest] = issues(rs.errors);
  if (first !== undefined) {
    return toBusinessError(service, first, {
      warnings: issues(rs.warnings).map((item) => toWarning(service, item)),
      errors: rest.map((item) => toBusinessError(service, item)),
    });
  }
  return new SabreError(`${service}: malformed response, without response or errors`, { retryable: false, raw: body });
}

function issues(list: SeatAvailabilityIssue[] | undefined): SeatAvailabilityIssue[] {
  return Array.isArray(list) ? (list.filter(isObject) as SeatAvailabilityIssue[]) : [];
}

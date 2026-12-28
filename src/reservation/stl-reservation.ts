// Retrieve Itinerary y Update Itinerary en STL 1.19 (`GetReservationRQ` y `UpdateReservationRQ`,
// `pnrbuilder/v1_19`): los requests `Stateful`, el parser de las dos respuestas, `IgnoreTransactionRQ`
// y el error de negocio de las escrituras de ADR-034. Lo comparten `confirmAirSegments` (#268) y
// `removeAirSegments` (#269). Ver ADR-034,
// wiki/entities/update-itinerary.md y wiki/sources/update-itinerary-*.md.
import { SabreBusinessError, type SabreBusinessErrorOptions, SabreGatewayError } from '../errors/index.js';
import { asArray, type SoapResponse, textOf } from '../http/soap-transport.js';
import { xmlEscape } from '../http/xml-escape.js';
import type { SessionRequest } from '../session/session.js';

/** El servicio de los errores de las escrituras de ADR-034, también cuando falla la lectura previa. */
export const UPDATE_RESERVATION_SERVICE = 'updateReservation';
const PNRBUILDER_NAMESPACE = 'http://webservices.sabre.com/pnrbuilder/v1_19';
const SABRE_XML_NAMESPACE = 'http://webservices.sabre.com/sabreXML/2011/10';

// ---------- Tipos públicos ----------

/**
 * An air segment of the PNR (`Segment/Air` of STL 1.19), after the change. Dates come exactly as
 * Sabre sends them: airport local time, without a zone (`"2021-03-30T11:45:00"`).
 */
export interface ReservationAirSegment {
  /**
   * `Air@id`: the id of the segment in the PNR, the one passed in `expectedSegmentIds` or
   * `segmentIds`. In the official examples it matches `Segment@id` and `Product@id`. **It is not
   * the `itemId` of `booking.get`**: the relation between the two is not confirmed.
   */
  id: string;
  /**
   * `Segment/Product@id`: the id that `ProductUpdate op="D"` deletes. Missing if the `Segment` has
   * no `Product`. `removeAirSegments` requires it to be equal to `id` in each segment to delete
   * (`SEGMENT_ID_MISMATCH`), because the relation between the two is not confirmed.
   */
  productId?: string;
  /** `Air@sequence`: the order of the segment in the itinerary (1, 2…). */
  sequence: number;
  /** `MarketingAirlineCode`. */
  marketingCarrier?: string;
  /** `MarketingFlightNumber` (or `FlightNumber` if it does not come). */
  flightNumber?: string;
  /** `DepartureAirport`. */
  from?: string;
  /** `ArrivalAirport`. */
  to?: string;
  /** `DepartureDateTime`, local time without a zone. */
  departure?: string;
  /** `ArrivalDateTime`, local time without a zone. */
  arrival?: string;
  /**
   * `ActionCode` in the previous read (`GetReservationRS`). Missing if the segment was not in that
   * read.
   */
  previousStatus?: string;
  /** `ActionCode` actual: `HK`, `TK`, `UN`, `HX`, `KK`… */
  status: string;
}

/** A warning of an ADR-034 write: from Sabre (`Warnings/Warning`) or from the SDK (`NOT_APPLIED`). */
export interface ReservationUpdateWarning {
  /**
   * `NOT_APPLIED`: Sabre answered `Success`, but a segment did not end up as requested (a confirmed
   * one that is not in `HK`, or a deleted one that is still in the PNR or whose `UpdateResult` is
   * not `SUCCESS`). `UNEXPECTED_CHANGE`: `changed` has segments that were not requested (they
   * disappeared or changed status); they go in `segmentIds`. `SABRE_WARNING`: a `Warnings/Warning`
   * from Sabre without a code; if it has a `Code`, that one is used.
   */
  code: string;
  message: string;
  /** The segments it refers to, if it refers to any. */
  segmentIds?: string[];
}

/**
 * Why an ADR-034 write was not made:
 * - `SEGMENTS_CHANGED`: the `TK` segments of the PNR are not exactly `expectedSegmentIds`
 *   (`confirmAirSegments`). Nothing was written.
 * - `SEGMENT_NOT_FOUND` / `SEGMENT_STATUS_NOT_ALLOWED`: a segment to delete does not exist or is
 *   not in `allowedStatuses` (`removeAirSegments`). Nothing was written.
 * - `SEGMENT_ID_MISMATCH`: a segment to delete has no `Product@id`, or it is not equal to its
 *   `Air@id` (`removeAirSegments`): `ProductUpdate op="D"` could delete another segment. Nothing
 *   was written.
 * - `SABRE_ERROR`: an `Errors/Error` (or `stl:ApplicationResults/Error`) from Sabre in the read
 *   (`GetReservationRS`) or in the write (`UpdateReservationRS` without `Success`), with its `code`
 *   and its text as is. `PREVIOUS ENTRY ACTIVE` in the write is not `SABRE_ERROR`: it is uncertain.
 */
export type ReservationUpdateErrorReason = 'SEGMENTS_CHANGED' | 'SEGMENT_NOT_FOUND' | 'SEGMENT_ID_MISMATCH' | 'SEGMENT_STATUS_NOT_ALLOWED' | 'SABRE_ERROR';

export interface SabreReservationUpdateErrorOptions extends Omit<SabreBusinessErrorOptions, 'service'> {
  reason: ReservationUpdateErrorReason;
  /** Sabre's `Error/Severity`, as is (`MODERATE`…). Only with `SABRE_ERROR`. */
  severity?: string;
  /** The ids that the consumer sent (`expectedSegmentIds` or `segmentIds`). */
  expectedSegments?: readonly string[];
  /**
   * With `SEGMENTS_CHANGED`: the ids that are in `TK` in the PNR. With `SEGMENT_NOT_FOUND`,
   * `SEGMENT_ID_MISMATCH` and `SEGMENT_STATUS_NOT_ALLOWED`: the requested ids that did not pass the
   * check (they are not in the PNR, their `Product@id` is missing or different, or their status is
   * not in `allowedStatuses`).
   */
  actualSegments?: readonly string[];
}

/**
 * An ADR-034 write that **was not made**: either Sabre says so (`SABRE_ERROR`) or the previous
 * local check does (`SEGMENTS_CHANGED`…). It is a `SabreBusinessError` with
 * `service: 'updateReservation'` and `retryable: false`; `code` is Sabre's, or the same `reason` in
 * the local checks.
 */
export class SabreReservationUpdateError extends SabreBusinessError {
  override name = 'SabreReservationUpdateError';
  readonly reason: ReservationUpdateErrorReason;
  readonly severity: string | undefined;
  readonly expectedSegments: readonly string[];
  readonly actualSegments: readonly string[];

  constructor(message: string, options: SabreReservationUpdateErrorOptions) {
    super(message, { ...options, service: UPDATE_RESERVATION_SERVICE });
    this.reason = options.reason;
    this.severity = options.severity;
    this.expectedSegments = options.expectedSegments ?? [];
    this.actualSegments = options.actualSegments ?? [];
  }
}

// ---------- Requests ----------

/** `GetReservationRQ` `Stateful`, `FULL`, como los ejemplos oficiales: deja el PNR en el AAA. */
export function getReservationPayload(locator: string): string {
  return [
    `<GetReservationRQ Version="1.19.0" xmlns="${PNRBUILDER_NAMESPACE}">`,
    `<Locator>${xmlEscape(locator)}</Locator>`,
    '<RequestType>Stateful</RequestType>',
    '<ReturnOptions><SubjectAreas><SubjectArea>FULL</SubjectArea></SubjectAreas></ReturnOptions>',
    '</GetReservationRQ>',
  ].join('');
}

/**
 * `UpdateReservationRQ` `Stateful` con `commitTransaction="true"` (el ET va en la misma llamada) y
 * `RetrievePNR="true"`, como el ejemplo «Change Status». `items` son los `ReservationUpdateItem`
 * sin el `UpdateId`, que va de 1 en adelante. `ReceivedFrom` va como `<Name>`, como en el ejemplo
 * de `CONFIRM-ALL` y en la respuesta (el de Cancel usa `<AgentName>`: Q-141).
 */
export function updateReservationPayload(items: readonly string[], receivedFrom: string): string {
  return [
    `<UpdateReservationRQ Version="1.19.0" xmlns="${PNRBUILDER_NAMESPACE}">`,
    '<RequestType commitTransaction="true">Stateful</RequestType>',
    '<ReturnOptions RetrievePNR="true" IncludeUpdateDetails="true"><ViewName>Full</ViewName></ReturnOptions>',
    '<ReservationUpdateList>',
    ...items.map((item, index) => `<ReservationUpdateItem UpdateId="${index + 1}">${item}</ReservationUpdateItem>`),
    `<ReceivedFrom><Name>${xmlEscape(receivedFrom)}</Name></ReceivedFrom>`,
    '</ReservationUpdateList>',
    '</UpdateReservationRQ>',
  ].join('');
}

/** `AirItineraryUpdate/Action = CONFIRM-ALL`: pasa todos los `TK` a `HK`. */
export const CONFIRM_ALL_ITEM = '<AirItineraryUpdate><Action>CONFIRM-ALL</Action></AirItineraryUpdate>';

/**
 * `ProductUpdate id="<id>" op="D"`: borra el segmento con ese `Product@id`, que en los ejemplos
 * oficiales coincide con `Air@id` (Cancel Air Segments). `removeAirSegments` lo comprueba antes
 * de escribir (`SEGMENT_ID_MISMATCH`). Un `ReservationUpdateItem` por segmento.
 */
export function deleteSegmentItem(id: string): string {
  return `<ProductUpdate id="${xmlEscape(id)}" op="D"/>`;
}

/** `IgnoreTransactionLLSRQ` 2.0.0 (el `I` del host): descarta lo que no se commiteó en el AAA. */
export function ignoreTransactionRequest(operation: string): SessionRequest {
  return {
    service: 'ignoreTransaction',
    action: 'IgnoreTransactionLLSRQ',
    payload: `<IgnoreTransactionRQ Version="2.0.0" xmlns="${SABRE_XML_NAMESPACE}"/>`,
    // Repetir un IG no cambia nada: no hay nada que commitear.
    idempotent: true,
    operation,
  };
}

// ---------- Respuestas ----------

type XmlNode = Record<string, unknown>;

const node = (value: unknown): XmlNode | undefined => {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'object' && first !== null ? (first as XmlNode) : undefined;
};
const attribute = (value: unknown, name: string): string | undefined => {
  const found = node(value)?.[`@${name}`];
  if (typeof found !== 'string') return undefined;
  const trimmed = found.trim();
  return trimmed === '' ? undefined : trimmed;
};
const text = (value: unknown): string | undefined => {
  const found = textOf(Array.isArray(value) ? value[0] : value)?.trim();
  return found === undefined || found === '' ? undefined : found;
};

/** Un `Errors/Error` de STL 1.19: `Code`, `Message` y `Severity` como elementos (o atributos). */
export interface StlError {
  code: string;
  message: string;
  severity?: string;
}

/** Lo que el SDK lee de `GetReservationRS` o `UpdateReservationRS`. */
export interface StlReservationResponse {
  /** `Success` presente (solo en `UpdateReservationRS`). */
  success: boolean;
  errors: StlError[];
  warnings: ReservationUpdateWarning[];
  /** `BookingDetails/RecordLocator`, si viene `Reservation`. */
  locator: string | undefined;
  /** Los segmentos aéreos, en el orden del PNR; `undefined` si no viene `Reservation`. */
  segments: ReservationAirSegment[] | undefined;
  /** `Results/UpdateResult`: uno por `UpdateId` (no llega con `CONFIRM-ALL`). */
  updateResults: { updateId: string; status: string | undefined }[];
}

/**
 * Lee `GetReservationRS` o `UpdateReservationRS` (STL 1.19). Un payload con otro nombre, o un
 * segmento aéreo sin `id`, `sequence` o `ActionCode`, lanza `SabreGatewayError` (respuesta no
 * reconocida): quien llama decide si eso es un fallo seguro o un incierto.
 */
export function parseStlReservation(response: SoapResponse, expected: 'GetReservationRS' | 'UpdateReservationRS'): StlReservationResponse {
  const { payload } = response;
  if (response.payloadName !== expected) throw unrecognized(`expected ${expected} and got ${response.payloadName}`, response);
  const reservation = node(payload.Reservation);
  return {
    success: 'Success' in payload,
    errors: asArray(node(payload.Errors)?.Error).map(stlError),
    warnings: [
      ...response.warnings.map((warning) => ({ code: warning.code, message: warning.message })),
      ...asArray(node(payload.Warnings)?.Warning).map(stlWarning),
    ],
    locator: reservation === undefined ? undefined : text(node(reservation.BookingDetails)?.RecordLocator),
    segments: reservation === undefined ? undefined : airSegments(reservation, response),
    updateResults: asArray(node(payload.Results)?.UpdateResult).map((result) => ({
      updateId: attribute(result, 'UpdateId') ?? '',
      status: attribute(result, 'Status'),
    })),
  };
}

function stlError(entry: unknown): StlError {
  const element = node(entry) ?? {};
  const code = text(element.Code) ?? attribute(entry, 'Code') ?? 'UNKNOWN';
  const message = text(element.Message) ?? attribute(entry, 'Message') ?? text(entry) ?? 'no detail';
  const severity = text(element.Severity) ?? attribute(entry, 'Severity');
  return severity === undefined ? { code, message } : { code, message, severity };
}

function stlWarning(entry: unknown): ReservationUpdateWarning {
  const element = node(entry) ?? {};
  const code = text(element.Code) ?? attribute(entry, 'Code') ?? 'SABRE_WARNING';
  const message = text(element.Message) ?? text(entry) ?? 'no detail';
  return { code, message };
}

function airSegments(reservation: XmlNode, response: SoapResponse): ReservationAirSegment[] {
  const segments = asArray(node(node(reservation.PassengerReservation)?.Segments)?.Segment);
  const result: ReservationAirSegment[] = [];
  for (const segment of segments) {
    // Un `Segment` puede ser de hotel, auto, ARNK…: solo cuentan los que traen `Air`.
    const air = node(node(segment)?.Air);
    if (air === undefined) continue;
    const id = attribute(air, 'id') ?? attribute(segment, 'id');
    const sequenceText = attribute(air, 'sequence') ?? attribute(segment, 'sequence');
    const status = text(air.ActionCode);
    if (id === undefined || sequenceText === undefined || !/^\d+$/.test(sequenceText) || status === undefined) {
      throw unrecognized('an air segment without id, sequence or ActionCode', response);
    }
    const fields = {
      marketingCarrier: text(air.MarketingAirlineCode),
      flightNumber: text(air.MarketingFlightNumber) ?? text(air.FlightNumber),
      from: text(air.DepartureAirport),
      to: text(air.ArrivalAirport),
      departure: text(air.DepartureDateTime),
      arrival: text(air.ArrivalDateTime),
    };
    const productId = attribute(node(asArray(node(segment)?.Product)[0]), 'id');
    const found: ReservationAirSegment = { id, ...(productId === undefined ? {} : { productId }), sequence: Number(sequenceText), status };
    for (const [key, value] of Object.entries(fields)) if (value !== undefined) (found as unknown as Record<string, string>)[key] = value;
    result.push(found);
  }
  return result;
}

/** `SabreGatewayError` de una respuesta que el SDK no entiende. */
export function unrecognized(detail: string, response: Pick<SoapResponse, 'status' | 'raw'>): SabreGatewayError {
  return new SabreGatewayError(`${UPDATE_RESERVATION_SERVICE}: unrecognized response (${detail})`, {
    protocol: 'soap',
    status: response.status,
    retryable: false,
    raw: response.raw,
  });
}

/** El `SabreReservationUpdateError` de un `Errors/Error` de Sabre; los demás van en `errors`. */
export function sabreErrorOf(
  errors: readonly StlError[],
  response: Pick<SoapResponse, 'raw'>,
  warnings?: SabreBusinessErrorOptions['warnings'],
): SabreReservationUpdateError {
  const make = (error: StlError, rest: SabreReservationUpdateError[] = []) =>
    new SabreReservationUpdateError(`${UPDATE_RESERVATION_SERVICE}: ${error.code} ${error.message}`, {
      reason: 'SABRE_ERROR',
      code: error.code,
      raw: response.raw,
      errors: rest,
      ...(error.severity === undefined ? {} : { severity: error.severity }),
      ...(warnings === undefined ? {} : { warnings }),
    });
  const [first, ...rest] = errors;
  if (first === undefined) throw new Error('sabre-client: sabreErrorOf without errors');
  return make(
    first,
    rest.map((error) => make(error)),
  );
}

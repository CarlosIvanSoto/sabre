// Get Itinerary History (`TravelItineraryHistoryLLSRQ` 2.4.0): el historial de un PNR, el `*H` del
// host. Ver ADR-027 (B1),
// wiki/sources/get-itinerary-history-v2-4-0-design.md y wiki/entities/get-itinerary-history.md.
import type { RequestOptions } from '../air/bargain-finder-max.js';
import { SabreWarning } from '../errors/index.js';
import { asArray, respondedAtField, type SoapResponse, textOf } from '../http/soap-transport.js';
import { xmlEscape } from '../http/xml-escape.js';
import type { SessionRequest } from '../session/session.js';
import { HISTORY_ENTRY_WITHOUT_ACTION } from './constants.js';

export const RESERVATION_HISTORY_SERVICE = 'itineraryHistory';
const NAMESPACE = 'http://webservices.sabre.com/sabreXML/2011/10';

export type ReservationHistoryOptions = RequestOptions;

/**
 * An item with its action and its text: `GeneralInfo` or `RemarkInfo/Remark`. Sabre does not
 * publish the catalog of `action`. In CERT these came: `A4S` (SSR), `A7` (ticketing), `A9` (phone),
 * `AN` (name), `APE` (email) and `ADT`. The leading `A` is an addition and the `X`, a removal.
 */
export interface ReservationHistoryText {
  /**
   * `@Action`. It is `''` when Sabre does not send it (the official sample has
   * `<GeneralInfo><Text>INVOICE</Text></GeneralInfo>`); the response then has a
   * `HISTORY_ENTRY_WITHOUT_ACTION` `SabreWarning`.
   */
  action: string;
  /** `Text`, as is. It can carry passenger data. */
  text: string;
}

/** A `FlightSegment` of the history, as it was in that transaction. */
export interface ReservationHistoryFlightSegment {
  /**
   * `@Action`: `AS` (addition) or `XS` (removal), according to the responses and the design. It is
   * `''` when Sabre does not send it; the response then has a `HISTORY_ENTRY_WITHOUT_ACTION`
   * `SabreWarning`.
   */
  action: string;
  /** `@Status` at that moment (`HK`, `HKNN`, `UN`…). */
  status?: string;
  /** `MarketingAirline@Code`. */
  marketingAirline?: string;
  /** `@FlightNumber`. */
  flightNumber?: string;
  /** `@ResBookDesigCode`: the booking class. */
  bookingClass?: string;
  /** `OriginLocation@LocationCode`. */
  origin?: string;
  /** `DestinationLocation@LocationCode`. */
  destination?: string;
  /** `@DepartureDateTime` as is, without a year (`"12-19T13:10"`). Resolve it with `resolveHostDate`. */
  departureDateTime?: string;
  /** `@ArrivalDateTime` as is, without a year. */
  arrivalDateTime?: string;
  /** `@NumberInParty`. */
  numberInParty?: number;
  /** `SupplierRef@ID`: the airline's locator (`DCAA*DVDMYA`). */
  supplierRef?: string;
}

/**
 * A `Seat` of the history (`ItineraryInfo/ReservationItems/Item/Seats/Seat`): a seat of that
 * transaction with the flight it belongs to. In a schedule change it tells which seats were removed
 * or reassigned. The SDK does not interpret `action` or `status`: Sabre does not publish what they
 * mean. It does not include `CustomerName`, the passenger's name: that is only in the raw response.
 */
export interface ReservationHistorySeat {
  /**
   * `@Action`, as is: `A4G`, `X4G` and `X4G*` have been seen (with an asterisk, meaning not
   * confirmed). It is `''` when Sabre does not send it; the response then has a
   * `HISTORY_ENTRY_WITHOUT_ACTION` `SabreWarning`.
   */
  action: string;
  /** `@Status`, two codes joined together (`KKKK`, `KKUN`, `NNSS`), as is. Their order is not confirmed. */
  status?: string;
  /** `@Number`: the passenger assignment according to the design; in its example it is `"1.1"`. */
  number?: string;
  /** `@Type`. */
  type?: string;
  /** `FlightSegment/MarketingAirline@Code`. */
  marketingAirline?: string;
  /** `FlightSegment@FlightNumber`, or `MarketingAirline@FlightNumber` if it is missing. */
  flightNumber?: string;
  /** `FlightSegment@ResBookDesigCode`: the booking class. */
  bookingClass?: string;
  /** `FlightSegment/OriginLocation@LocationCode`. */
  origin?: string;
  /** `FlightSegment/DestinationLocation@LocationCode`. */
  destination?: string;
  /** `FlightSegment@DepartureDateTime` as is: `MM-DD`, without a year or a time (`"12-21"`). */
  departureDate?: string;
}

/** An `AccountingInfo` of the history: the accounting line, without its amounts. */
export interface ReservationHistoryAccounting {
  /** `@Action` (`HK` in the design). */
  action?: string;
  /**
   * `@Type`: `R` refund, `G` exchange with refund, `E` even exchange, `A` additional collection,
   * `L` discount, `B` bulk.
   */
  type?: string;
  /** `@LinkCode`. */
  linkCode?: string;
}

/**
 * A transaction of the history (`HistoricalInfo`): who signed it, when and from which PCC
 * (`ItineraryRef/Source`), and the items it changed. What the SDK does not type (cars, hotels,
 * rail, insurance, invoices, amounts, the passenger name of a seat) is in the raw response
 * (`onRawResponse`).
 */
export interface ReservationHistoryTransaction {
  /** `@RPH`: the number of the transaction's signature (`HSTSIG`). */
  rph?: number;
  /** `Source@CreateDateTime`, as is: with a year and without a zone (`"2026-11-04T17:15"`). */
  createdAt?: string;
  /** `Source@CreationAgent`: the sine of the agent who signed. */
  agent?: string;
  /** `Source@CreationAgentDutyCode`. */
  agentDutyCode?: string;
  /** `Source@CreationAgentFunctionCode`. */
  agentFunctionCode?: string;
  /** `Source@PseudoCityCode`: the PCC of the agent's signature. */
  pcc?: string;
  /**
   * `Source@AAA_PseudoCityCode`: the PCC of the agent's AAA. The sample writes it
   * `AAAPseudoCityCode`, without the underscore; the SDK reads both.
   */
  aaaPcc?: string;
  /** `Source@ReceivedFrom`: the received-from field of the transaction. */
  receivedFrom?: string;
  /** `ItineraryInfo/ReservationItems/Item/FlightSegment`, in order. */
  flightSegments: ReservationHistoryFlightSegment[];
  /**
   * `ItineraryInfo/ReservationItems/Item/Seats/Seat`, in order. It is `[]` when the transaction has
   * no seats.
   */
  seats: ReservationHistorySeat[];
  /** `GeneralInfo`, in order: SSR, ticketing, phones, names, emails… as text. */
  generalInfo: ReservationHistoryText[];
  /** `RemarkInfo/Remark`, in order. */
  remarks: ReservationHistoryText[];
  /** `AccountingInfo`, in order. */
  accounting: ReservationHistoryAccounting[];
}

export interface ReservationHistoryResponse {
  /** The transactions (`HistoricalInfo`), in Sabre's order. */
  transactions: ReservationHistoryTransaction[];
  /** The `stl:Warning` items of the response. They do not throw. */
  warnings: SabreWarning[];
  /** `eb:Timestamp` of Sabre's response, in ISO 8601 UTC. Missing if Sabre does not send it. */
  respondedAt?: string;
}

const LOCATOR = /^[A-Z0-9]{6}$/;

/** Si un texto es un localizador de Sabre: 6 caracteres alfanuméricos en mayúscula. */
export function isRecordLocator(value: unknown): value is string {
  return typeof value === 'string' && LOCATOR.test(value);
}

/** Cuerpo de `TravelItineraryHistoryRQ` con el localizador (`JX HST*<localizador>`). */
export function reservationHistoryPayload(locator: string): string {
  return `<TravelItineraryHistoryRQ Version="2.4.0" xmlns="${NAMESPACE}"><UniqueID ID="${xmlEscape(locator)}"/></TravelItineraryHistoryRQ>`;
}

/** Es una lectura: se reintenta ante `USG_*_BUSY`, transitorios y red. */
export function reservationHistoryRequest(locator: string, options: ReservationHistoryOptions): SessionRequest {
  return {
    service: RESERVATION_HISTORY_SERVICE,
    action: 'TravelItineraryHistoryLLSRQ',
    payload: reservationHistoryPayload(locator),
    idempotent: true,
    operation: 'reservation.history',
    ...options,
  };
}

type XmlNode = Record<string, unknown>;

function node(value: unknown): XmlNode | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'object' && first !== null ? (first as XmlNode) : undefined;
}

function attribute(value: unknown, name: string): string | undefined {
  const text = node(value)?.[`@${name}`];
  if (typeof text !== 'string') return undefined;
  const trimmed = text.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Los campos opcionales que llegaron, sin claves en `undefined`. */
function defined<T extends Record<string, unknown>>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

function integer(value: string | undefined): number | undefined {
  return value !== undefined && /^\d+$/.test(value) ? Number(value) : undefined;
}

/** Los elementos sin `@Action` de una respuesta, para dar un solo warning por tipo de elemento. */
type MissingActions = Map<string, { count: number; rphs: Set<number> }>;

const ELEMENT_ORDER = ['GeneralInfo', 'Remark', 'FlightSegment', 'Seat'] as const;

/**
 * Lee `TravelItineraryHistoryRS`. Un `GeneralInfo`, `Remark`, `FlightSegment` o `Seat` sin
 * `@Action` se conserva con `action: ''` y suma un `SabreWarning` `HISTORY_ENTRY_WITHOUT_ACTION`
 * por tipo de elemento, con la cuenta y los `rph`, sin el texto.
 */
export function parseReservationHistoryResponse(response: SoapResponse): ReservationHistoryResponse {
  const missing: MissingActions = new Map();
  const transactions = asArray(response.payload.HistoricalInfo).map((info) => transaction(node(info) ?? {}, missing));
  const withoutAction = ELEMENT_ORDER.flatMap((element) => {
    const found = missing.get(element);
    if (found === undefined) return [];
    const rphs = [...found.rphs].sort((a, b) => a - b);
    const where = rphs.length === 0 ? '' : ` (RPH ${rphs.join(', ')})`;
    return [
      new SabreWarning(`${RESERVATION_HISTORY_SERVICE}: ${found.count} ${element} without Action${where}`, {
        service: RESERVATION_HISTORY_SERVICE,
        code: HISTORY_ENTRY_WITHOUT_ACTION,
        // Sin `raw`: el sobre trae nombres, SSR y tarjetas. El resumen es solo elemento, cuenta y rph.
      }),
    ];
  });
  return { transactions, warnings: [...response.warnings, ...withoutAction], ...respondedAtField(response.raw) };
}

/**
 * El `@Action` del elemento, o `''` si falta; en ese caso lo anota para el warning. Un elemento sin
 * atributos ni hijos (`<Seat/>`) llega del parser como `''`, no como objeto: no se lee ni se
 * cuenta, igual que antes de #285.
 */
function actionOf(entry: unknown, element: string, rph: number | undefined, missing: MissingActions): string {
  const action = attribute(entry, 'Action');
  if (action !== undefined) return action;
  const found = missing.get(element) ?? { count: 0, rphs: new Set<number>() };
  found.count += 1;
  if (rph !== undefined) found.rphs.add(rph);
  missing.set(element, found);
  return '';
}

function transaction(info: XmlNode, missing: MissingActions): ReservationHistoryTransaction {
  const source = node(node(info.ItineraryRef)?.Source);
  const rph = integer(attribute(info, 'RPH'));
  const items = asArray(node(node(info.ItineraryInfo)?.ReservationItems)?.Item);
  const flightSegments = items.flatMap((item) => asArray(node(item)?.FlightSegment).map((segment) => flightSegment(node(segment) ?? {}, rph, missing)));
  const seats = items.flatMap((item) =>
    asArray(node(item)?.Seats).flatMap((group) => asArray(node(group)?.Seat).map((seat) => historySeat(node(seat) ?? {}, rph, missing))),
  );
  return {
    ...defined({
      rph,
      createdAt: attribute(source, 'CreateDateTime'),
      agent: attribute(source, 'CreationAgent'),
      agentDutyCode: attribute(source, 'CreationAgentDutyCode'),
      agentFunctionCode: attribute(source, 'CreationAgentFunctionCode'),
      pcc: attribute(source, 'PseudoCityCode'),
      aaaPcc: attribute(source, 'AAA_PseudoCityCode') ?? attribute(source, 'AAAPseudoCityCode'),
      receivedFrom: attribute(source, 'ReceivedFrom'),
    }),
    flightSegments,
    seats,
    generalInfo: asArray(info.GeneralInfo).map((entry) => textEntry(entry, 'GeneralInfo', rph, missing)),
    remarks: asArray(node(info.RemarkInfo)?.Remark).map((entry) => textEntry(entry, 'Remark', rph, missing)),
    accounting: asArray(info.AccountingInfo).map((entry) =>
      defined({ action: attribute(entry, 'Action'), type: attribute(entry, 'Type'), linkCode: attribute(entry, 'LinkCode') }),
    ),
  };
}

function textEntry(entry: unknown, element: string, rph: number | undefined, missing: MissingActions): ReservationHistoryText {
  const action = actionOf(entry, element, rph, missing);
  const texts = asArray(node(entry)?.Text).map((text) => textOf(text) ?? '');
  return { action, text: texts.join('\n') };
}

function historySeat(seat: XmlNode, rph: number | undefined, missing: MissingActions): ReservationHistorySeat {
  const action = actionOf(seat, 'Seat', rph, missing);
  const segment = node(seat.FlightSegment);
  return {
    action,
    ...defined({
      status: attribute(seat, 'Status'),
      number: attribute(seat, 'Number'),
      type: attribute(seat, 'Type'),
      marketingAirline: attribute(segment?.MarketingAirline, 'Code'),
      flightNumber: attribute(segment, 'FlightNumber') ?? attribute(segment?.MarketingAirline, 'FlightNumber'),
      bookingClass: attribute(segment, 'ResBookDesigCode'),
      origin: attribute(segment?.OriginLocation, 'LocationCode'),
      destination: attribute(segment?.DestinationLocation, 'LocationCode'),
      departureDate: attribute(segment, 'DepartureDateTime'),
    }),
  };
}

function flightSegment(segment: XmlNode, rph: number | undefined, missing: MissingActions): ReservationHistoryFlightSegment {
  const action = actionOf(segment, 'FlightSegment', rph, missing);
  return {
    action,
    ...defined({
      status: attribute(segment, 'Status'),
      marketingAirline: attribute(segment.MarketingAirline, 'Code'),
      flightNumber: attribute(segment, 'FlightNumber') ?? attribute(segment.MarketingAirline, 'FlightNumber'),
      bookingClass: attribute(segment, 'ResBookDesigCode'),
      origin: attribute(segment.OriginLocation, 'LocationCode'),
      destination: attribute(segment.DestinationLocation, 'LocationCode'),
      departureDateTime: attribute(segment, 'DepartureDateTime'),
      arrivalDateTime: attribute(segment, 'ArrivalDateTime'),
      numberInParty: integer(attribute(segment, 'NumberInParty')),
      supplierRef: attribute(segment.SupplierRef, 'ID'),
    }),
  };
}

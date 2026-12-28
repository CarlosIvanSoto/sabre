// Fake de colas para los tests de los consumidores: un `fetch` que responde como Sabre a la sesión
// SOAP, a Queue Management, a las ventas del día (ADR-030) y a los cambios de itinerario (ADR-034;
// ver reservation-update-fake.ts), y en REST a la búsqueda, la revalidación y los asientos (#326; ver
// shopping-fake.ts) y a la reserva y la emisión (F3.1, ADR-031; ver booking-fake.ts), sin red. Ver sabre-wiki/wiki/sdk/tier-3-sesion-y-colas-soap.md
// (punto 7 y su decisión). Se publica en `sabre-client/testing`, fuera del bundle principal.
//
// Las respuestas imitan lo observado en producción (#95, #96 y #97): la cola vacía como
// `QUEUE SELECTED WAS EMPTY`, el fin de cola en el `Paragraph`, `place` dentro de una cola que
// mueve el PNR y devuelve el siguiente, y los errores de host con el código en `ShortText`.
import { XMLParser } from 'fast-xml-parser';
import { createBookingHandler, type QueueFakeBooking, type QueueFakeTicketing, type QueueFakeTicketingControl } from './booking-fake.js';
import { END_OF_DISPLAY, OFF_QUEUE, QUEUE_EMPTY } from '../queue/queue-access.js';
import { parseQueueParagraph } from '../queue/queue-paragraph.js';
import { signatureLocator } from '../queue/queue-place.js';
import type { QueueActivityCounters } from '../queue/queue-activity.js';
import { MAX_QUEUE_NUMBER, MESSAGE_QUEUE, MIN_QUEUE_NUMBER, type QueueRef, toQueueRef } from '../queue/queue-ref.js';
import type { DailySalesTransaction } from '../reporting/daily-sales-summary.js';
import { createTripSearchHandler, type QueueFakeTripSearch } from './trip-search-fake.js';
import {
  createReservationUpdateHandler,
  type QueueFakeAirSegment,
  type QueueFakeReservationUpdate,
  type ReservationUpdateReply,
} from './reservation-update-fake.js';
import type {
  ReservationHistoryAccounting,
  ReservationHistoryFlightSegment,
  ReservationHistorySeat,
  ReservationHistoryText,
  ReservationHistoryTransaction,
} from '../reservation/reservation-history.js';

/** Un PNR del fake, con los campos que Sabre manda en `Line`. */
export interface QueueFakePnr {
  /** Localizador de 6 caracteres alfanuméricos. */
  locator: string;
  /**
   * Las líneas del PNR en formato de host, como el `Paragraph` de Access Queue. Si no termina en
   * una línea de firma (`… HHMM/DDMMMYY <localizador> H`), el fake agrega una: `place` dentro de
   * una cola saca el localizador de ahí, igual que con Sabre. `selection` `AL` y `AC` filtran por
   * los segmentos del párrafo, y `PI` por su aviso de PIC (`011  SEE REMARKS`), como los lee
   * `parseQueueParagraph`.
   */
  paragraph?: readonly string[];
  /** `Line/DateTime`, tal cual. Es la fecha por la que filtra `selection` `QD`. */
  placedAt?: string;
  /** `Line/POS/Source`. `selection` `AK` filtra por el PCC más la firma (`'ABCDAAT'`). */
  placedBy?: { agentSine?: string; pseudoCityCode?: string };
  /** `Line/PassengerName`. Solo llega en `list` con `primaryPassenger: true`. */
  primaryPassenger?: string;
}

/**
 * Los contadores de `queue.activity` que se siembran para una cola. `numMessages` no va: sale
 * siempre de lo que hay en la cola del fake.
 */
export type QueueFakeActivity = Partial<Omit<QueueActivityCounters, 'numMessages'>>;

/**
 * Una transacción del historial de un PNR, como la devuelve `reservation.history`. Las listas que
 * falten van vacías.
 */
export type QueueFakeHistoryTransaction = Omit<ReservationHistoryTransaction, 'flightSegments' | 'seats' | 'generalInfo' | 'remarks' | 'accounting'> & {
  flightSegments?: readonly ReservationHistoryFlightSegment[];
  seats?: readonly ReservationHistorySeat[];
  generalInfo?: readonly ReservationHistoryText[];
  remarks?: readonly ReservationHistoryText[];
  accounting?: readonly ReservationHistoryAccounting[];
};

/**
 * Un día de ventas para `reporting.dailySalesSummary`: las transacciones, y lo que se quiera forzar.
 * Sin `status`, el reporte sale `complete`.
 */
export interface QueueFakeDailySalesDay {
  transactions: readonly DailySalesTransaction[];
  /** `incomplete` agrega `Error status="Incomplete"` con `failedDocuments`; `deferred`, `reportId` y `isQueryStillRunning`. */
  status?: 'complete' | 'incomplete' | 'deferred';
  /** Los documentos que fallaron, con `status: 'incomplete'`. */
  failedDocuments?: readonly string[];
  /** Con `status: 'deferred'`. Por defecto, `reportId: 'FAKE-REPORT'` y `queryStillRunning: true`. */
  deferred?: { reportId?: string; chunkNumber?: number; maxChunks?: number; queryStillRunning?: boolean };
  /** Un error forzado, p. ej. `'45100'` (Branch Access) o `'21212'` (versión): el SDK lanza `SabreBusinessError`. */
  errorCode?: string;
  agencyName?: string;
}

/** Un PNR: sus campos, o solo el párrafo. Con solo el párrafo, el localizador sale de la línea de firma. */
export type QueueFakeItem = QueueFakePnr | readonly string[];

export interface QueueFakeOptions {
  /**
   * El contenido de cada cola, en orden. La clave es el número de cola (`'12'`, de 0 a 511), una
   * cola alfabética (`'S'`, una o dos letras mayúsculas) o una cola con nombre (`'name:HOTELS'`, o
   * `'HOTELS'` sin el prefijo). La alfabética y la con nombre viajan por atributos distintos
   * (`Number` y `Name`, ADR-028). El fake no distingue PCC: las colas son las mismas para cualquier
   * `pcc`.
   *
   * La `'S'` es la cola de mensajes: cada elemento es el texto de un mensaje (`string[]`), no un
   * PNR. `access` lo muestra sin `Line`, como Sabre en CERT, e `ignore` lo deja en la cola. Que
   * `remove` lo saque es un supuesto del fake: no se probó con Sabre.
   */
  queues?: Readonly<Record<string, readonly QueueFakeItem[]>>;
  /** PNR que no están en ninguna cola, para colocarlos con `place({ locators })`. */
  pnrs?: readonly QueueFakeItem[];
  /**
   * Los contadores de `queue.activity` por cola, con las mismas claves que `queues`. `numMessages`
   * sale del estado del fake, como en `count`: sin el PNR en pantalla (CERT, #167). Los demás valen
   * lo que se siembre aquí, o 0. Las acciones del fake (`ignore`, `remove`, `place`, `exit`) **no**
   * los cambian: no se probó qué contador sube Sabre con cada una (Q-097).
   */
  activity?: Readonly<Record<string, QueueFakeActivity>>;
  /**
   * El historial de cada PNR para `reservation.history`, por localizador. Un PNR que el fake
   * conoce y no está aquí devuelve una transacción sintética (la creación). Un localizador que
   * el fake no conoce da un error de host marcado como no simulado.
   */
  histories?: Readonly<Record<string, readonly QueueFakeHistoryTransaction[]>>;
  /**
   * Las ventas de `reporting.dailySalesSummary`, por PCC y fecha (`'YYYY-MM-DD'`): las
   * transacciones del día, o un `QueueFakeDailySalesDay` para forzar `incomplete`, `deferred` o un
   * error. Sin `pcc` en el request vale el PCC de la sesión, y sin `date`, el día de `now()` en
   * `dailySalesTimeZone`. Un PCC o un día sin
   * sembrar da un reporte `complete` vacío, como un PCC que no emite (producción).
   * Las transacciones se devuelven en el orden sembrado; el filtro `documentType` se simula
   * (con `RFND` también entran las `RFD`, el código real del reembolso), los demás no. Los
   * `totals` salen vacíos.
   */
  dailySales?: Readonly<Record<string, Readonly<Record<string, readonly DailySalesTransaction[] | QueueFakeDailySalesDay>>>>;
  /**
   * La zona IANA del «día en curso» de `dailySalesSummary` sin `date`, p. ej. `'America/Mexico_City'`.
   * Sabre usa el día local del PCC (producción, y Q-106 con `QD`): con México, entre
   * las 18:00 y las 24:00 locales el día UTC ya es el siguiente. Por defecto, `'UTC'`.
   */
  dailySalesTimeZone?: string;
  /**
   * Los PNR de `reservation.searchByUpdateDate` (ADR-033), cada uno con su PCC creador, los PCC
   * que lo pueden ver y sus instantes de modificación; el tope de la vista y errores forzados.
   * Necesita `tripSearchTimeZone`. No se simula el retraso entre un cambio y su aparición.
   */
  tripSearch?: QueueFakeTripSearch;
  /**
   * La zona IANA en que Sabre lee `UpdateDate@After`/`@Before` y escribe el `TimeStamp` de la
   * raíz de `Trip_SearchRS`, p. ej. `'America/Mexico_City'`. **Sin default**, como el
   * `timeZone` del request: un consumidor que pase otra zona ve la ventana corrida y
   * `TIMEZONE_MISMATCH`, como con Sabre. Sin ella, `Trip_SearchRQ` no se simula.
   */
  tripSearchTimeZone?: string;
  /**
   * Los PNR de `reservation.confirmAirSegments` y `removeAirSegments` (ADR-034), con sus
   * segmentos aéreos, y los desenlaces forzados de cada `UpdateReservationRQ`: un error de Sabre,
   * un incierto (con el cambio guardado o no) o `notApplied`. Simula `GetReservationRQ`,
   * `UpdateReservationRQ` con `CONFIRM-ALL` o `ProductUpdate op="D"` e `IgnoreTransactionLLSRQ`;
   * cada escritura queda en `calls` con su `receivedFrom`, y `airSegments()` muestra el estado.
   */
  reservationUpdate?: QueueFakeReservationUpdate;
  /**
   * Reservas para el cliente REST (`Sabre`), por localizador, sin pasar por `booking.create`. Las
   * que crea `booking.create` se suman solas, con localizadores `FAKEAA`, `FAKEAB`…
   */
  bookings?: Readonly<Record<string, QueueFakeBooking>>;
  /**
   * Desenlaces forzados de `tickets.fulfill` y del void (`tickets.void` y `booking.cancel` con
   * `VOID` comparten la lista), en orden. Sin forzar, Fulfill emite un boleto `TE` (y
   * `BOOKING_FULFILLED` si ya hay uno vigente), y el void lo deja en `TV`; solo `booking.cancel`
   * con `cancelAll` cancela además la reserva.
   */
  ticketing?: QueueFakeTicketing;
  /** Reloj de las fechas de `count` y de `place`. Por defecto, `new Date()`. Las fechas van en UTC. */
  now?: () => Date;
}

/** Qué le pidió el SDK al fake. */
export type QueueFakeCommand =
  | 'open'
  | 'close'
  | 'ping'
  | 'count'
  | 'access'
  | 'list'
  | 'ignore'
  | 'remove'
  | 'exit'
  | 'place'
  | 'activity'
  | 'history'
  | 'dailySalesSummary'
  | 'tripSearch'
  | 'getReservation'
  | 'updateReservation'
  | 'ignoreTransaction'
  | 'token'
  | 'createBooking'
  | 'getBooking'
  | 'cancelBooking'
  | 'fulfill'
  | 'voidTickets'
  | 'bargainFinderMax'
  | 'revalidateItinerary'
  | 'getSeats';

export interface QueueFakeCall {
  command: QueueFakeCommand;
  /** La cola de `access` y `list`. */
  queue?: QueueRef;
  /**
   * El localizador de `history`, de las llamadas REST de reserva y emisión, de `getSeats` por
   * `pnrLocator`, de `getReservation` y de `updateReservation` (el PNR que leyó la sesión).
   */
  locator?: string;
  /** El `ReceivedFrom` de `updateReservation`, tal cual llegó. */
  receivedFrom?: string;
  /** El PCC de `tripSearch`, y el PCC y la fecha que pidió `dailySalesSummary`, si los mandó. */
  pcc?: string;
  date?: string;
}

export interface QueueFake {
  /** Se pasa como `config.fetch` de `SabreLegacy` y de `Sabre`: el mismo atiende SOAP y REST. */
  readonly fetch: typeof fetch;
  /** Los localizadores de una cola, en orden, con lo que el recorrido haya sacado o colocado. */
  locators(queue: QueueRef): string[];
  /** El texto de los mensajes que siguen en la cola `S`, en orden. */
  messages(): string[][];
  /**
   * Los segmentos aéreos actuales de un PNR de `reservationUpdate`, con lo que hayan cambiado las
   * escrituras, o `undefined` si no está sembrado.
   */
  airSegments(locator: string): QueueFakeAirSegment[] | undefined;
  /**
   * Chooses the next outcome of `tickets.fulfill` and of the void on this same fake, for example
   * `fake.ticketing.next({ fulfill: { downline: 'COMMISSION_REQUIRED' } })`.
   */
  readonly ticketing: QueueFakeTicketingControl;
  /** Las llamadas recibidas, en orden. */
  readonly calls: readonly QueueFakeCall[];
  /** Cuántas sesiones siguen abiertas: sirve para comprobar que el consumidor las cierra. */
  readonly openSessions: number;
  /**
   * Vence todas las sesiones abiertas. La siguiente llamada de cada una recibe el fault de una
   * sesión vencida (`USG_INVALID_SECURITY_TOKEN`), y el SDK la convierte en `SabreSessionError`
   * con `kind: 'expired'`.
   */
  expireSessions(): void;
}

const SWS_NAMESPACE = 'http://webservices.sabre.com/sabreXML/2011/10';
const STL_NAMESPACE = 'http://services.sabre.com/STL/v01';
const SIGNATURE_DATE = '1200/01JAN26';
const LOCATOR = /^[A-Z0-9]{6}$/;
const NAVIGATION: Readonly<Record<string, QueueFakeCommand>> = { I: 'ignore', QR: 'remove', QXI: 'exit' };

type XmlNode = Record<string, unknown>;

interface Pnr {
  locator: string;
  paragraph: readonly string[];
  primaryPassenger: string | undefined;
}

/** Un PNR dentro de una cola: el PNR y los datos de su colocación. */
interface Entry {
  /** Vacío en un mensaje de la `S`. */
  locator: string;
  /** El texto de un mensaje de la `S`. */
  message?: readonly string[];
  placedAt: string | undefined;
  placedBy: { agentSine?: string; pseudoCityCode?: string } | undefined;
  /** El PIC con que se colocó con `place`. Los PNR sembrados lo sacan del aviso de su párrafo. */
  instructionCode?: number;
}

interface Session {
  conversationId: string;
  /**
   * La cola en la que está la sesión y la posición del PNR en pantalla. Con `selection`, `matches`
   * dice qué PNR cumplen: el recorrido salta los demás.
   */
  inside: { key: string; index: number; matches?: (entry: Entry) => boolean } | undefined;
}

/**
 * Las funciones de `selection` que simula el fake (#202). En `list`, Sabre acepta solo `QD` y `AK`
 * (producción, #155); en `access` y `count`, cualquiera (#213), pero el fake simula solo estas.
 * Las demás dan un error de host marcado como no simulado.
 */
export const QUEUE_FAKE_SELECTION_FUNCTIONS = ['QD', 'AK', 'AL', 'PI', 'AC'] as const;
const LIST_SELECTION_FUNCTIONS = ['QD', 'AK'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** `05NOV` o `5NOV` contra un `placedAt` `2026-11-05T…` (o `11-05T…`, sin año). */
function placedOn(placedAt: string | undefined, criteria: string): boolean {
  const date = /^(\d{1,2})([A-Z]{3})$/.exec(criteria.toUpperCase());
  const placed = /(\d{2})-(\d{2})T/.exec(placedAt ?? '');
  if (date === null || placed === null) return false;
  return Number(placed[1]) === MONTHS.indexOf(date[2]!) + 1 && Number(placed[2]) === Number(date[1]);
}

interface Reply {
  status: number;
  body: string;
}

function fail(message: string): never {
  throw new TypeError(`sabre-client/testing: ${message}`);
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  isArray: (name) => name === 'QueueIdentifier' || name === 'UniqueID' || name === 'Selection',
});

function node(value: unknown): XmlNode | undefined {
  if (Array.isArray(value)) return node(value[0]);
  return typeof value === 'object' && value !== null ? (value as XmlNode) : undefined;
}

function nodes(value: unknown): XmlNode[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).filter((item): item is XmlNode => node(item) !== undefined);
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim();
  const inner = node(value)?.['#text'];
  return typeof inner === 'string' ? inner.trim() : undefined;
}

function attr(value: unknown, name: string): string | undefined {
  const found = node(value)?.[`@${name}`];
  return typeof found === 'string' ? found : undefined;
}

/** `{ [key]: value }` si hay valor (`exactOptionalPropertyTypes`). */
function optional<K extends string>(key: K, value: string | undefined): { [P in K]?: string } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: string };
}

// biome-ignore lint/suspicious/noShadowRestrictedNames: helper local de XML; el `escape` global no se usa.
function escape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Clave interna de una cola (ADR-028): `'12'` (numérica), `'S'` (alfabética) o `'name:HOTELS'` (con
 * nombre). Las alfabéticas y las con nombre viajan por atributos distintos, así que no comparten clave.
 */
function queueKey(queue: QueueRef): string {
  if (typeof queue === 'number') return String(queue);
  if (typeof queue === 'string') return queue;
  return `${NAME_PREFIX}${queue.name}`;
}

const NAME_PREFIX = 'name:';
const ALPHA_KEY = /^[A-Z]{1,2}$/;

/**
 * Clave de `QueueFakeOptions.queues`: un número (`'12'`), una cola alfabética (`'S'`), o una con
 * nombre, como `'name:HOTELS'` o, sin el prefijo, `'HOTELS'`.
 */
function optionKey(key: string): string {
  if (key.startsWith(NAME_PREFIX) || /^\d+$/.test(key) || ALPHA_KEY.test(key)) return key;
  return `${NAME_PREFIX}${key}`;
}

/** La `QueueRef` de una clave interna. */
function refOfKey(key: string): QueueRef {
  if (key.startsWith(NAME_PREFIX)) return { name: key.slice(NAME_PREFIX.length) };
  return /^\d+$/.test(key) ? Number(key) : key;
}

/** Atributo de `QueueIdentifier` de una clave, como lo manda Sabre en la respuesta. */
function keyAttribute(key: string, pad = false): string {
  if (key.startsWith(NAME_PREFIX)) return `Name="${escape(key.slice(NAME_PREFIX.length))}"`;
  return `Number="${escape(pad && /^\d+$/.test(key) ? key.padStart(4, '0') : key)}"`;
}

function validateKey(key: string): void {
  if (/^\d+$/.test(key)) {
    const number = Number(key);
    if (number < MIN_QUEUE_NUMBER || number > MAX_QUEUE_NUMBER) fail(`la cola ${key} está fuera de 0–511`);
    return;
  }
  if (key.startsWith(NAME_PREFIX) ? key.slice(NAME_PREFIX.length).trim() === '' : key.trim() === '') {
    fail('el nombre de una cola no puede estar vacío');
  }
}

/** `MM-DDTHH:mm`, como el `DateTime` de `QueueCountRS` y `QueuePlaceRS`. */
function shortDate(date: Date): string {
  return date.toISOString().slice(5, 16);
}

/** `YYYY-MM-DDTHH:mm`, como el `Line/DateTime` real de Access Queue. */
function longDate(date: Date): string {
  return date.toISOString().slice(0, 16);
}

/** Un mensaje de `queues['S']`: una lista de líneas, con al menos una que no esté vacía. */
function toMessage(item: unknown, index: number): string[] {
  const label = `queues['${MESSAGE_QUEUE}'][${index}]`;
  if (!Array.isArray(item) || item.some((line) => typeof line !== 'string')) {
    fail(`${label}: la S es la cola de mensajes; cada elemento es el texto de un mensaje (string[])`);
  }
  const lines = item as string[];
  if (!lines.some((line) => line.trim() !== '')) fail(`${label}: el mensaje no puede estar vacío`);
  return [...lines];
}

function toPnr(item: QueueFakeItem, label: string): Pnr & Omit<Entry, 'locator'> {
  if (Array.isArray(item)) {
    const lines = item as readonly string[];
    const locator = signatureLocator(lines);
    if (locator === undefined) fail(`${label}: el párrafo no tiene línea de firma; pasa { locator, paragraph }`);
    return { locator, paragraph: [...lines], primaryPassenger: undefined, placedAt: undefined, placedBy: undefined };
  }
  const pnr = item as QueueFakePnr;
  if (typeof pnr !== 'object' || pnr === null || typeof pnr.locator !== 'string' || !LOCATOR.test(pnr.locator)) {
    fail(`${label}: locator debe ser de 6 caracteres alfanuméricos en mayúscula`);
  }
  const lines = [...(pnr.paragraph ?? [])];
  const signed = signatureLocator(lines);
  if (signed !== undefined && signed !== pnr.locator) fail(`${label}: la línea de firma es de ${signed}, no de ${pnr.locator}`);
  if (signed === undefined) lines.push(`XXXX.XXXX*AAA ${SIGNATURE_DATE} ${pnr.locator} H`);
  return {
    locator: pnr.locator,
    paragraph: lines,
    primaryPassenger: pnr.primaryPassenger,
    placedAt: pnr.placedAt,
    placedBy: pnr.placedBy,
  };
}

function envelope(action: string, conversationId: string, token: string | undefined, body: string, timestamp?: Date): string {
  const security =
    token === undefined
      ? ''
      : `<wsse:Security xmlns:wsse="http://schemas.xmlsoap.org/ws/2002/12/secext"><wsse:BinarySecurityToken valueType="String" EncodingType="wsse:Base64Binary">${escape(token)}</wsse:BinarySecurityToken></wsse:Security>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<soap-env:Envelope xmlns:soap-env="http://schemas.xmlsoap.org/soap/envelope/"><soap-env:Header>',
    '<eb:MessageHeader xmlns:eb="http://www.ebxml.org/namespaces/messageHeader" eb:version="1.0" soap-env:mustUnderstand="1">',
    `<eb:ConversationId>${escape(conversationId)}</eb:ConversationId><eb:Action>${escape(action)}</eb:Action>`,
    // `eb:Timestamp` en UTC y sin zona, como Sabre: solo en las respuestas que el SDK lo lee.
    timestamp === undefined ? '' : `<eb:MessageData><eb:Timestamp>${timestamp.toISOString().slice(0, 19)}</eb:Timestamp></eb:MessageData>`,
    '</eb:MessageHeader>',
    security,
    `</soap-env:Header><soap-env:Body>${body}</soap-env:Body></soap-env:Envelope>`,
  ].join('');
}

function results(status: 'Complete' | 'NotProcessed', inner: string): string {
  return `<stl:ApplicationResults status="${status}">${inner}</stl:ApplicationResults>`;
}

const success = '<stl:Success/>';

/** Un error de host con la forma real: `Message` sin `@code` y el código en `ShortText`. */
function hostResult(kind: 'Error' | 'Warning', message: string): string {
  return `<stl:${kind} type="BusinessLogic"><stl:SystemSpecificResults><stl:Message>${escape(message)}</stl:Message><stl:ShortText>ERR.SWS.HOST.ERROR_IN_RESPONSE</stl:ShortText></stl:SystemSpecificResults></stl:${kind}>`;
}

function textLines(lines: readonly string[]): string {
  return lines.map((line) => `<Text>${escape(line)}</Text>`).join('');
}

/** Lee la clave de una `QueueIdentifier` del request: `Number` (numérica o alfabética) o `Name`. */
function requestedKey(identifier: XmlNode | undefined): string | undefined {
  const number = attr(identifier, 'Number');
  if (number !== undefined) {
    const ref = toQueueRef(number);
    return ref === undefined ? undefined : queueKey(ref);
  }
  const name = attr(identifier, 'Name');
  return name === undefined ? undefined : `${NAME_PREFIX}${name}`;
}

const ACTIVITY_COUNTERS: ReadonlyArray<[keyof QueueFakeActivity, string]> = [
  ['ended', 'Ended'],
  ['ignored', 'Ignored'],
  ['moved', 'Moved'],
  ['removed', 'Removed'],
  ['transferred', 'Transferred'],
  ['leftMessageToContact', 'LeftMessageToContact'],
  ['unableToReach', 'UnableToReach'],
];

function toActivity(value: unknown, label: string): QueueFakeActivity {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${label} debe ser un objeto de contadores`);
  const known = new Set<string>(ACTIVITY_COUNTERS.map(([key]) => key));
  const result: QueueFakeActivity = {};
  for (const [key, count] of Object.entries(value)) {
    if (key === 'numMessages') fail(`${label}.numMessages sale de la cola del fake: no se siembra`);
    if (!known.has(key)) fail(`${label}.${key} no es un contador de queue.activity`);
    if (!Number.isInteger(count) || (count as number) < 0) fail(`${label}.${key} debe ser un entero de 0 en adelante`);
    result[key as keyof QueueFakeActivity] = count as number;
  }
  return result;
}

function toHistory(value: unknown, label: string): QueueFakeHistoryTransaction[] {
  if (!Array.isArray(value)) fail(`${label} debe ser una lista de transacciones`);
  return value.map((transaction: unknown, index) => {
    const at = `${label}[${index}]`;
    if (typeof transaction !== 'object' || transaction === null) fail(`${at} debe ser un objeto`);
    const t = transaction as QueueFakeHistoryTransaction;
    // `action` es un string, y puede ser `''` (Sabre no siempre la manda). Si no es un string, se frena acá, con el lugar exacto.
    for (const [list, name] of [
      [t.flightSegments, 'flightSegments'],
      [t.seats, 'seats'],
      [t.generalInfo, 'generalInfo'],
      [t.remarks, 'remarks'],
    ] as const) {
      if (list === undefined) continue;
      if (!Array.isArray(list)) fail(`${at}.${name} debe ser una lista`);
      list.forEach((entry: { action?: unknown }, position: number) => {
        if (typeof entry?.action !== 'string') fail(`${at}.${name}[${position}].action debe ser un string (puede ser '')`);
      });
    }
    if (t.accounting !== undefined && !Array.isArray(t.accounting)) fail(`${at}.accounting debe ser una lista`);
    return t;
  });
}

const attrs = (pairs: ReadonlyArray<[string, string | number | undefined]>): string =>
  pairs.map(([name, value]) => (value === undefined ? '' : ` ${name}="${escape(String(value))}"`)).join('');

/** Las líneas de un texto del historial, una por `Text`. */
const historyText = (text: string): string =>
  text
    .split('\n')
    .map((line) => `<Text>${escape(line)}</Text>`)
    .join('');

/** El `@Action` de un elemento del historial: `''` se manda sin atributo, como cuando Sabre no la trae. */
const actionAttr = (action: string): string | undefined => (action === '' ? undefined : action);

/** Los `Seats` de una transacción, en un `Item` aparte del de los vuelos (como en el design). */
function historySeats(seats: readonly ReservationHistorySeat[]): string {
  if (seats.length === 0) return '';
  const items = seats.map((seat) => {
    const flight = [
      seat.destination === undefined ? '' : `<DestinationLocation${attrs([['LocationCode', seat.destination]])}/>`,
      seat.origin === undefined ? '' : `<OriginLocation${attrs([['LocationCode', seat.origin]])}/>`,
      seat.marketingAirline === undefined && seat.flightNumber === undefined
        ? ''
        : `<MarketingAirline${attrs([
            ['Code', seat.marketingAirline],
            ['FlightNumber', seat.flightNumber],
          ])}/>`,
    ].join('');
    const hasFlight = flight !== '' || seat.departureDate !== undefined || seat.flightNumber !== undefined || seat.bookingClass !== undefined;
    return `<Seat${attrs([
      ['Action', actionAttr(seat.action)],
      ['Number', seat.number],
      ['Status', seat.status],
      ['Type', seat.type],
    ])}>${
      hasFlight
        ? `<FlightSegment${attrs([
            ['DepartureDateTime', seat.departureDate],
            ['FlightNumber', seat.flightNumber],
            ['ResBookDesigCode', seat.bookingClass],
          ])}>${flight}</FlightSegment>`
        : ''
    }</Seat>`;
  });
  return `<Item><Seats>${items.join('')}</Seats></Item>`;
}

/** Una transacción como `HistoricalInfo`, en el orden de las respuestas de CERT. */
function historicalInfo(t: QueueFakeHistoryTransaction): string {
  const segments = (t.flightSegments ?? []).map((segment) =>
    [
      `<Item><FlightSegment${attrs([
        ['Action', actionAttr(segment.action)],
        ['ArrivalDateTime', segment.arrivalDateTime],
        ['DepartureDateTime', segment.departureDateTime],
        ['FlightNumber', segment.flightNumber],
        ['NumberInParty', segment.numberInParty],
        ['ResBookDesigCode', segment.bookingClass],
        ['Status', segment.status],
      ])}>`,
      segment.destination === undefined ? '' : `<DestinationLocation${attrs([['LocationCode', segment.destination]])}/>`,
      segment.marketingAirline === undefined ? '' : `<MarketingAirline${attrs([['Code', segment.marketingAirline]])}/>`,
      segment.origin === undefined ? '' : `<OriginLocation${attrs([['LocationCode', segment.origin]])}/>`,
      segment.supplierRef === undefined ? '' : `<SupplierRef${attrs([['ID', segment.supplierRef]])}/>`,
      '</FlightSegment></Item>',
    ].join(''),
  );
  return [
    `<HistoricalInfo${attrs([['RPH', t.rph]])}>`,
    ...(t.generalInfo ?? []).map((entry) => `<GeneralInfo${attrs([['Action', actionAttr(entry.action)]])}>${historyText(entry.text)}</GeneralInfo>`),
    segments.length === 0 && (t.seats ?? []).length === 0
      ? ''
      : `<ItineraryInfo><ReservationItems>${segments.join('')}${historySeats(t.seats ?? [])}</ReservationItems></ItineraryInfo>`,
    (t.remarks ?? []).length === 0
      ? ''
      : `<RemarkInfo>${(t.remarks ?? []).map((entry) => `<Remark${attrs([['Action', actionAttr(entry.action)]])}>${historyText(entry.text)}</Remark>`).join('')}</RemarkInfo>`,
    ...(t.accounting ?? []).map(
      (entry) =>
        `<AccountingInfo${attrs([
          ['Action', entry.action],
          ['Type', entry.type],
          ['LinkCode', entry.linkCode],
        ])}/>`,
    ),
    `<ItineraryRef><Source${attrs([
      ['AAA_PseudoCityCode', t.aaaPcc],
      ['CreateDateTime', t.createdAt],
      ['CreationAgent', t.agent],
      ['CreationAgentDutyCode', t.agentDutyCode],
      ['CreationAgentFunctionCode', t.agentFunctionCode],
      ['PseudoCityCode', t.pcc],
      ['ReceivedFrom', t.receivedFrom],
    ])}/></ItineraryRef>`,
    '</HistoricalInfo>',
  ].join('');
}

const DAILY_SALES_DATE = /^\d{4}-\d{2}-\d{2}$/;

function toDailySalesDay(value: unknown, label: string): QueueFakeDailySalesDay {
  const day = (Array.isArray(value) ? { transactions: value } : value) as QueueFakeDailySalesDay;
  if (typeof day !== 'object' || day === null || !Array.isArray(day.transactions)) fail(`${label} debe ser una lista de transacciones o { transactions }`);
  if (day.status !== undefined && !['complete', 'incomplete', 'deferred'].includes(day.status))
    fail(`${label}.status debe ser complete, incomplete o deferred`);
  for (const [index, t] of day.transactions.entries()) {
    const at = `${label}.transactions[${index}]`;
    if (typeof t !== 'object' || t === null) fail(`${at} debe ser un objeto`);
    for (const field of ['documentType', 'transactionCode', 'settlementType', 'documentNumber', 'agentSine', 'transactionDateTime'] as const) {
      if (typeof t[field] !== 'string') fail(`${at}.${field} debe ser un string`);
    }
    if (typeof t.airline?.code !== 'string') fail(`${at}.airline.code debe ser un string`);
  }
  return day;
}

/** Una `Transaction` de `DailySalesSummaryRS`, como la lee el SDK. */
function transactionXml(t: DailySalesTransaction): string {
  const el = (name: string, value: string | undefined): string => (value === undefined ? '' : `<asr:${name}>${escape(value)}</asr:${name}>`);
  const payments =
    t.payments === undefined
      ? ''
      : `<asr:Payments>${el('CurrencyCode', t.payments.currencyCode)}<asr:DocumentPayment>${el('PaymentTotal', t.payments.total)}${t.payments.details
          .map(
            (d) =>
              `<asr:PaymentDetail${attrs([
                ['fop', d.fop],
                ['category', d.category],
                ['cardType', d.cardType],
              ])}>${el('PaymentAmount', d.amount)}</asr:PaymentDetail>`,
          )
          .join('')}</asr:DocumentPayment></asr:Payments>`;
  const flags = attrs([
    ['nonInteractive', t.nonInteractive === undefined ? undefined : String(t.nonInteractive)],
    ['electronicDocument', t.electronicDocument === undefined ? undefined : String(t.electronicDocument)],
    ['itineraryType', t.itineraryType],
    ['automatedRefund', t.automatedRefund === undefined ? undefined : String(t.automatedRefund)],
  ]);
  return [
    `<asr:Transaction${flags}>`,
    el('DocumentType', t.documentType),
    el('SettlementType', t.settlementType),
    el('PnrLocator', t.pnrLocator),
    el('PassengerName', t.passengerName),
    '<asr:DocumentDetails>',
    el('DocumentNumber', t.documentNumber),
    el('LastConjunctiveDocumentNumber', t.lastConjunctiveDocumentNumber),
    el('StockType', t.stockType),
    el('DocumentStatusCode', t.documentStatusCode),
    el('TransactionCode', t.transactionCode),
    '</asr:DocumentDetails>',
    `<asr:AirlineCode${attrs([['AirlineNumber', t.airline.number]])}>${escape(t.airline.code)}</asr:AirlineCode>`,
    t.commission === undefined ? '' : `<asr:Commission>${el('Amount', t.commission.amount)}${el('Percent', t.commission.percent)}</asr:Commission>`,
    payments,
    el('AgentSine', t.agentSine),
    el('AgentPseudoCity', t.agentPseudoCity),
    el('TransactionDateTime', t.transactionDateTime),
    '</asr:Transaction>',
  ].join('');
}

/** Lo que Sabre responde al historial de otro PNR con la sesión dentro de una cola (CERT, Q-102). */
const NOT_ALLOWED_INSIDE_QUEUE = 'NAK6 -NOT ALLOWED- FINISH OR IGNORE OTHER ACTIVITY';

export function createQueueFake(options: QueueFakeOptions = {}): QueueFake {
  if (typeof options !== 'object' || options === null) fail('options debe ser un objeto');
  const now = options.now ?? (() => new Date());
  if (typeof now !== 'function') fail('now debe ser una función');

  const pnrs = new Map<string, Pnr>();
  const queues = new Map<string, Entry[]>();
  const sessions = new Map<string, Session>();
  const calls: QueueFakeCall[] = [];
  let tokens = 0;

  const register = (item: QueueFakeItem, label: string): Pnr & Omit<Entry, 'locator'> => {
    const pnr = toPnr(item, label);
    const known = pnrs.get(pnr.locator);
    if (known !== undefined && JSON.stringify(known.paragraph) !== JSON.stringify(pnr.paragraph)) {
      fail(`${label}: el PNR ${pnr.locator} aparece con dos párrafos distintos`);
    }
    if (known === undefined) {
      pnrs.set(pnr.locator, { locator: pnr.locator, paragraph: pnr.paragraph, primaryPassenger: pnr.primaryPassenger });
    }
    return pnr;
  };

  for (const [optionName, items] of Object.entries(options.queues ?? {})) {
    const key = optionKey(optionName);
    validateKey(key);
    if (!Array.isArray(items)) fail(`queues['${key}'] debe ser una lista`);
    if (key === MESSAGE_QUEUE) {
      queues.set(
        key,
        items.map((item, index) => ({ locator: '', placedAt: undefined, placedBy: undefined, message: toMessage(item, index) })),
      );
      continue;
    }
    queues.set(
      key,
      items.map((item, index) => {
        const { locator, placedAt, placedBy } = register(item, `queues['${key}'][${index}]`);
        return { locator, placedAt, placedBy };
      }),
    );
  }
  for (const [index, item] of (options.pnrs ?? []).entries()) register(item, `pnrs[${index}]`);

  const activity = new Map<string, QueueFakeActivity>();
  for (const [optionName, counters] of Object.entries(options.activity ?? {})) {
    const key = optionKey(optionName);
    validateKey(key);
    activity.set(key, toActivity(counters, `activity['${key}']`));
  }
  const dailySalesTimeZone = options.dailySalesTimeZone ?? 'UTC';
  let dailySalesDay: Intl.DateTimeFormat;
  try {
    // `en-CA` da la fecha como `YYYY-MM-DD`.
    dailySalesDay = new Intl.DateTimeFormat('en-CA', { timeZone: dailySalesTimeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    fail(`dailySalesTimeZone: '${dailySalesTimeZone}' no es una zona IANA válida`);
  }
  const dailySales = new Map<string, QueueFakeDailySalesDay>();
  for (const [pccKey, days] of Object.entries(options.dailySales ?? {})) {
    if (!/^[A-Z0-9]{3,4}$/.test(pccKey)) fail(`dailySales['${pccKey}']: la clave debe ser un PCC de 3 o 4 letras mayúsculas o dígitos`);
    if (typeof days !== 'object' || days === null) fail(`dailySales['${pccKey}'] debe ser un objeto con las fechas`);
    for (const [date, day] of Object.entries(days)) {
      if (!DAILY_SALES_DATE.test(date)) fail(`dailySales['${pccKey}']['${date}']: la fecha debe tener la forma 'YYYY-MM-DD'`);
      dailySales.set(`${pccKey} ${date}`, toDailySalesDay(day, `dailySales['${pccKey}']['${date}']`));
    }
  }
  const tripSearch = createTripSearchHandler(options.tripSearch, options.tripSearchTimeZone, now);
  const reservationUpdate = createReservationUpdateHandler(options.reservationUpdate, (call) => calls.push(call));
  const histories = new Map<string, QueueFakeHistoryTransaction[]>();
  for (const [locator, transactions] of Object.entries(options.histories ?? {})) {
    if (!LOCATOR.test(locator)) fail(`histories['${locator}']: la clave debe ser un localizador de 6 caracteres alfanuméricos en mayúscula`);
    histories.set(locator, toHistory(transactions, `histories['${locator}']`));
  }

  const queue = (key: string): Entry[] => {
    let entries = queues.get(key);
    if (entries === undefined) {
      entries = [];
      queues.set(key, entries);
    }
    return entries;
  };

  // --- Respuestas de sesión ---------------------------------------------------------------

  const invalidToken = (conversationId: string, token: string | undefined): Reply => ({
    status: 500,
    body: envelope(
      'ErrorRS',
      conversationId,
      token,
      `<soap-env:Fault><faultcode>soap-env:Client.InvalidSecurityToken</faultcode><faultstring>Invalid or Expired binary security token: ${escape(token ?? '')}</faultstring><detail><StackTrace>com.sabre.universalservices.base.session.SessionException: errors.session.USG_INVALID_SECURITY_TOKEN</StackTrace></detail></soap-env:Fault>`,
    ),
  });

  const reply = (action: string, session: Session, token: string, body: string): Reply => ({
    status: 200,
    body: envelope(action, session.conversationId, token, body),
  });

  // --- Colas --------------------------------------------------------------------------

  const lineXml = (entry: Entry, extra: { number?: number; passenger?: boolean } = {}): string => {
    const pnr = pnrs.get(entry.locator);
    const source =
      entry.placedBy === undefined
        ? ''
        : `<POS><Source${entry.placedBy.agentSine === undefined ? '' : ` AgentSine="${escape(entry.placedBy.agentSine)}"`}${entry.placedBy.pseudoCityCode === undefined ? '' : ` PseudoCityCode="${escape(entry.placedBy.pseudoCityCode)}"`}/></POS>`;
    return [
      extra.number === undefined ? '<Line>' : `<Line Number="${extra.number}">`,
      entry.placedAt === undefined ? '' : `<DateTime>${escape(entry.placedAt)}</DateTime>`,
      source,
      extra.passenger === true && pnr?.primaryPassenger !== undefined ? `<PassengerName>${escape(pnr.primaryPassenger)}</PassengerName>` : '',
      `<UniqueID ID="${escape(entry.locator)}"/>`,
      '</Line>',
    ].join('');
  };

  const accessRS = (inner: string): string => `<QueueAccessRS xmlns="${SWS_NAMESPACE}" xmlns:stl="${STL_NAMESPACE}" Version="2.1.1">${inner}</QueueAccessRS>`;
  const placeRS = (inner: string): string => `<QueuePlaceRS xmlns="${SWS_NAMESPACE}" xmlns:stl="${STL_NAMESPACE}" Version="2.0.4">${inner}</QueuePlaceRS>`;
  const accessError = (message: string): string => accessRS(results('NotProcessed', hostResult('Error', message)));
  const placeError = (message: string): string => placeRS(results('NotProcessed', hostResult('Error', message)));

  /** El paso en el que queda la sesión: el PNR en pantalla o el fin de cola. */
  /**
   * Si un PNR cumple un filtro de `selection`. `undefined` si la función no se simula. `AC` acepta
   * una sola letra (todos los estados que empiezan con ella), como el host.
   */
  const matchesFilter = (entry: Entry, fn: string, criteria: string): boolean | undefined => {
    if (entry.message !== undefined) return false;
    const wanted = criteria.trim().toUpperCase();
    const paragraph = () => parseQueueParagraph(pnrs.get(entry.locator)?.paragraph ?? [], { referenceDate: now() });
    switch (fn.toUpperCase()) {
      case 'QD':
        return placedOn(entry.placedAt, wanted);
      case 'AK':
        return `${entry.placedBy?.pseudoCityCode ?? ''}${entry.placedBy?.agentSine ?? ''}`.toUpperCase() === wanted;
      case 'AL':
        return paragraph().segments.some((segment) => segment.kind === 'air' && segment.airlineCode === wanted);
      case 'AC':
        return paragraph().segments.some((segment) => segment.status.startsWith(wanted));
      case 'PI': {
        const code = Number(wanted);
        if (entry.instructionCode !== undefined) return entry.instructionCode === code;
        return paragraph().messages.some((message) => message.instructionCode === code);
      }
      default:
        return undefined;
    }
  };

  /**
   * Los filtros de un request, como predicado. Un código que el fake no simula da el mensaje del
   * error de host, en vez de ignorarlo.
   */
  const selectionOf = (rq: XmlNode, allowed: readonly string[]): { matches?: (entry: Entry) => boolean; error?: string } => {
    const filters = nodes(rq.Selection).map((selection) => ({
      fn: (attr(selection, 'Function') ?? '').toUpperCase(),
      criteria: attr(selection, 'Criteria') ?? '',
    }));
    if (filters.length === 0) return {};
    const unsupported = filters.find((filter) => !allowed.includes(filter.fn));
    if (unsupported !== undefined) return { error: `sabre-client/testing: selection ${unsupported.fn} no está simulado (simula ${allowed.join(', ')})` };
    return { matches: (entry) => filters.every((filter) => matchesFilter(entry, filter.fn, filter.criteria) === true) };
  };

  /** Con `selection`, deja el cursor en el próximo PNR que cumple. */
  const advance = (session: Session): void => {
    const inside = session.inside;
    if (inside?.matches === undefined) return;
    const entries = queue(inside.key);
    while (inside.index < entries.length && !inside.matches(entries[inside.index]!)) inside.index += 1;
  };

  const step = (session: Session): string => {
    advance(session);
    const inside = session.inside;
    const entry = inside === undefined ? undefined : queue(inside.key)[inside.index];
    if (entry === undefined) {
      session.inside = undefined;
      return accessRS(`${results('Complete', success)}<Paragraph>${textLines([END_OF_DISPLAY])}</Paragraph>`);
    }
    if (entry.message !== undefined) {
      return accessRS(`${results('Complete', success)}<Paragraph>${textLines(entry.message)}</Paragraph>`);
    }
    const pnr = pnrs.get(entry.locator)!;
    return accessRS(`${results('Complete', success)}${lineXml(entry)}<Paragraph>${textLines(pnr.paragraph)}</Paragraph>`);
  };

  /** Cuántos hay en una cola para `count` y `activity`: sin el PNR en pantalla (producción, #96; CERT, #167). */
  const waiting = (session: Session, key: string, entries: readonly Entry[]): number =>
    entries.length - (session.inside?.key === key && entries[session.inside.index] !== undefined ? 1 : 0);

  const countRS = (inner: string): string => `<QueueCountRS xmlns="${SWS_NAMESPACE}" xmlns:stl="${STL_NAMESPACE}" Version="2.2.1">${inner}</QueueCountRS>`;

  /**
   * `count` de todo el PCC, de una cola o de un rango, como en CERT y producción (#213): con una
   * cola, solo esa y sin `Totals`; con un rango, cada cola, las vacías con `Count="0"`, y los
   * `Totals` del rango. Con `selection` y una cola, cuenta los que cumplen y manda un `Totals` sin
   * `Type` con el total de la cola; sin cola o con un rango, da los errores de Sabre.
   */
  const count = (session: Session, rq: XmlNode): string => {
    const identifier = node(node(rq.QueueInfo)?.QueueIdentifier);
    const pcc = attr(identifier, 'PseudoCityCode') ?? '';
    const countError = (message: string) => countRS(results('NotProcessed', hostResult('Error', message)));
    const range = node(identifier?.Range);
    const requested = requestedKey(identifier);
    const { matches, error } = selectionOf(rq, QUEUE_FAKE_SELECTION_FUNCTIONS);
    if (matches !== undefined || error !== undefined) {
      // Sin cola, o con un rango, Sabre rechaza selection (CERT y producción, #213).
      if (range !== undefined) return countError('KEYS NOT ALLOWED');
      if (requested === undefined) return countError('QUEUE SELECTED NOT VALID OR CLOSED');
      if (error !== undefined) return countError(error);
    }
    const info = (identifiers: readonly string[]) =>
      `${results('Complete', success)}<QueueInfo DateTime="${shortDate(now())}" PseudoCityCode="${escape(pcc)}">${identifiers.join('')}</QueueInfo>`;
    const totalsXml = (messages: number, pnrs: number) =>
      `<Totals Count="${messages}" Type="MESSAGES"/><Totals Count="0" Type="SPECIALS"/><Totals Count="${pnrs}" Type="PNRS"/>`;
    // Con un PNR en pantalla, su cola no lo cuenta (producción, #96).
    const waitingIn = (key: string) => waiting(session, key, queues.get(key) ?? []);

    if (range !== undefined) {
      const start = Number(attr(range, 'Start'));
      const end = Number(attr(range, 'End'));
      const identifiers: string[] = [];
      let pnrsTotal = 0;
      for (let number = start; number <= end; number++) {
        const total = waitingIn(String(number));
        identifiers.push(`<QueueIdentifier Count="${total}" Number="${number}"/>`);
        pnrsTotal += total;
      }
      return countRS(`${info(identifiers)}${totalsXml(0, pnrsTotal)}`);
    }

    if (requested !== undefined) {
      if (matches === undefined) return countRS(info([`<QueueIdentifier Count="${waitingIn(requested)}" ${keyAttribute(requested)}/>`]));
      // Con selection: los que cumplen, y un Totals sin Type con el total de la cola (#213).
      const onScreen = session.inside?.key === requested ? queue(requested)[session.inside.index] : undefined;
      const matching = (queues.get(requested) ?? []).filter((entry) => entry !== onScreen && matches(entry)).length;
      return countRS(`${info([`<QueueIdentifier Count="${matching}" ${keyAttribute(requested)}/>`])}<Totals Count="${waitingIn(requested)}"/>`);
    }

    let pnrsTotal = 0;
    let messages = 0;
    const identifiers: string[] = [];
    for (const [queueKey, entries] of queues) {
      const total = waiting(session, queueKey, entries);
      if (total <= 0) continue;
      identifiers.push(`<QueueIdentifier Count="${total}" ${keyAttribute(queueKey)}/>`);
      // Las alfabéticas (la S) son de mensajes; las numéricas y las con nombre, de PNR.
      if (ALPHA_KEY.test(queueKey)) messages += total;
      else pnrsTotal += total;
    }
    return countRS(`${info(identifiers)}${totalsXml(messages, pnrsTotal)}`);
  };

  const access = (session: Session, rq: XmlNode): string => {
    const navigation = attr(rq.Navigation, 'Action');
    if (navigation !== undefined) return navigate(session, rq, navigation);

    const identifier = node(rq.QueueIdentifier);
    const key = requestedKey(identifier);
    if (key === undefined) return accessError('sabre-client/testing: QueueIdentifier sin Number ni Name');
    const isList = node(identifier?.List) !== undefined;
    calls.push({ command: isList ? 'list' : 'access', queue: refOfKey(key) });

    // En la lista, Sabre acepta solo QD o AK, con este mensaje (producción, #155).
    if (isList && nodes(rq.Selection).some((selection) => !LIST_SELECTION_FUNCTIONS.includes((attr(selection, 'Function') ?? '').toUpperCase()))) {
      return accessError('VALID SELECTION CODE FOR QUEUE LIST ARE QD OR AK');
    }
    const { matches, error } = selectionOf(rq, QUEUE_FAKE_SELECTION_FUNCTIONS);
    if (error !== undefined) return accessError(error);
    const entries = queue(key);
    if (entries.length === 0) return accessError(QUEUE_EMPTY);

    if (isList) {
      const passenger = attr(identifier?.List, 'PrimaryPassenger') === 'true';
      // Con selection, las Line que cumplen, renumeradas desde 1. Si ninguna cumple, la respuesta
      // va sin Line (supuesto del fake: no se grabó una lista filtrada vacía).
      const listed = matches === undefined ? entries : entries.filter(matches);
      const lines = listed.map((entry, index) => lineXml(entry, { number: index + 1, passenger })).join('');
      return accessRS(`${results('Complete', success)}${lines}`);
    }
    // Con selection, el recorrido salta los PNR que no cumplen y termina en END OF DISPLAY, como en
    // producción (#155). Si ninguno cumple, END OF DISPLAY al entrar: supuesto del fake.
    session.inside = { key, index: 0, ...(matches === undefined ? {} : { matches }) };
    return step(session);
  };

  const navigate = (session: Session, rq: XmlNode, action: string): string => {
    const command = NAVIGATION[action];
    if (command === undefined) return accessError(`sabre-client/testing: Navigation ${action} no está simulado`);
    calls.push({ command });
    const inside = session.inside;
    if (action === 'QXI') {
      if (inside === undefined) return accessError(OFF_QUEUE);
      session.inside = undefined;
      return accessRS(results('Complete', success));
    }
    // Fuera de una cola, producción responde `IGD` a `I`. Se supone lo mismo para `QR`.
    if (inside === undefined) return accessError('IGD');
    const current = queue(inside.key)[inside.index];
    if (current === undefined) return step(session);

    if (action === 'I') {
      inside.index += 1;
      return step(session);
    }
    const from = nodes(rq.QueueIdentifier).map((identifier) => requestedKey(identifier) ?? '');
    const targets = from.length === 0 ? [inside.key] : from;
    for (const key of targets) {
      const entries = queue(key);
      const position = key === inside.key ? inside.index : entries.findIndex((entry) => entry.locator === current.locator);
      if (position >= 0 && entries[position]?.locator === current.locator) entries.splice(position, 1);
    }
    // Si no salió de la cola en curso, el cursor avanza como con `I`.
    if (!targets.includes(inside.key)) inside.index += 1;
    return step(session);
  };

  const place = (session: Session, rq: XmlNode): string => {
    calls.push({ command: 'place' });
    const info = node(rq.QueueInfo);
    const targets = nodes(info?.QueueIdentifier).map((identifier) => ({
      key: requestedKey(identifier) ?? '',
      pcc: attr(identifier, 'PseudoCityCode'),
      instructionCode: attr(identifier, 'PrefatoryInstructionCode'),
    }));
    const locators = nodes(info?.UniqueID).map((id) => attr(id, 'ID') ?? '');
    const inside = session.inside;
    const moving = inside !== undefined && locators.length === 0;

    // Producción pide el PIC siempre, aunque el design lo dé como opcional (#97).
    if (targets.some((target) => target.instructionCode === undefined)) {
      return placeError(moving ? 'NEED INSTRUCTION NUMBER' : 'INSTRUCTION NUMBER NOT IN RANGE');
    }
    for (const target of targets) validateKey(target.key);
    if (targets.some((target) => target.key === MESSAGE_QUEUE)) return placeError('sabre-client/testing: place a la cola S no está simulado');

    const at = now();
    const add = (locator: string, target: (typeof targets)[number]): void => {
      const entries = queue(target.key);
      if (entries.some((entry) => entry.locator === locator)) return;
      const code = Number(target.instructionCode);
      entries.push({
        locator,
        placedAt: longDate(at),
        placedBy: target.pcc === undefined ? undefined : { pseudoCityCode: target.pcc },
        ...(Number.isInteger(code) ? { instructionCode: code } : {}),
      });
    };

    if (moving) {
      const current = queue(inside.key)[inside.index];
      if (current === undefined) return placeError('sabre-client/testing: no hay PNR en pantalla');
      // El PNR se mueve: sale de la cola en curso y queda en las de destino (#97).
      queue(inside.key).splice(inside.index, 1);
      for (const target of targets) add(current.locator, target);
      advance(session);
      const next = queue(inside.key)[inside.index];
      if (next === undefined) {
        session.inside = undefined;
        return placeRS(results('Complete', `${success}${hostResult('Warning', END_OF_DISPLAY)}`));
      }
      return placeRS(`${results('Complete', success)}${textLines(pnrs.get(next.locator)!.paragraph)}`);
    }

    // El fake no lleva el AAA fuera de una cola: sin localizadores no hay qué colocar.
    if (locators.length === 0) return placeError('sabre-client/testing: place fuera de una cola necesita locators');
    if (locators.some((locator) => !pnrs.has(locator))) return placeError('BAD PNR LOCATOR');
    const placements: string[] = [];
    for (const locator of locators) {
      for (const target of targets) {
        add(locator, target);
        const identifier = keyAttribute(target.key, true);
        const pcc = target.pcc === undefined ? '' : ` PseudoCityCode="${escape(target.pcc)}"`;
        placements.push(`<QueueInfo DateTime="${shortDate(at)}"><QueueIdentifier ${identifier}${pcc}/><UniqueID ID="${escape(locator)}"/></QueueInfo>`);
      }
    }
    return placeRS(`${results('Complete', success)}${placements.join('')}`);
  };

  // --- Get Queue Activity y Get Itinerary History ------------------------------------------

  /**
   * `activity` de todo el PCC, de una cola o de un rango, como en producción (#213): sin filtros,
   * las colas con algún contador; con una cola, solo esa y sin `Totals`; con un rango, cada cola,
   * también las que están en cero, y los `Totals` del rango.
   */
  const analyze = (session: Session, rq: XmlNode): string => {
    calls.push({ command: 'activity' });
    const identifier = node(node(rq.QueueInfo)?.QueueIdentifier);
    const pcc = attr(identifier, 'PseudoCityCode') ?? '';
    const countersOf = (key: string): Record<string, number> => {
      const seeded = activity.get(key) ?? {};
      const counters: Record<string, number> = { NumMessages: waiting(session, key, queues.get(key) ?? []) };
      for (const [name, element] of ACTIVITY_COUNTERS) counters[element] = seeded[name] ?? 0;
      return counters;
    };
    const countersXml = (counters: Record<string, number>) =>
      Object.entries(counters)
        .map(([element, value]) => `<${element} Count="${value}"/>`)
        .join('');

    let keys: string[];
    let withTotals = true;
    const range = node(identifier?.Range);
    const requested = requestedKey(identifier);
    if (range !== undefined) {
      keys = [];
      for (let number = Number(attr(range, 'Start')); number <= Number(attr(range, 'End')); number++) keys.push(String(number));
    } else if (requested !== undefined) {
      keys = [requested];
      withTotals = false;
    } else {
      // Las colas del fake y las sembradas, una vez cada una. Como Sabre, se listan también colas
      // vacías con contadores, y no las que están en cero.
      keys = [...new Set([...queues.keys(), ...activity.keys()])].filter((key) => Object.values(countersOf(key)).some((value) => value !== 0));
    }

    const totals: Record<string, number> = { NumMessages: 0 };
    for (const [, element] of ACTIVITY_COUNTERS) totals[element] = 0;
    const identifiers = keys.map((key) => {
      const counters = countersOf(key);
      for (const [element, value] of Object.entries(counters)) totals[element] = (totals[element] ?? 0) + value;
      return `<QueueIdentifier ${keyAttribute(key)}>${countersXml(counters)}</QueueIdentifier>`;
    });
    const totalsXml = withTotals ? `<Totals>${countersXml(totals)}</Totals>` : '';
    return `<QueueAnalysisRS xmlns="${SWS_NAMESPACE}" xmlns:stl="${STL_NAMESPACE}" Version="2.0.0">${results('Complete', success)}<QueueInfo DateTime="${shortDate(now())}" PseudoCityCode="${escape(pcc)}">${identifiers.join('')}</QueueInfo>${totalsXml}</QueueAnalysisRS>`;
  };

  const history = (session: Session, rq: XmlNode): string => {
    const locator = attr(rq.UniqueID, 'ID') ?? '';
    calls.push({ command: 'history', locator });
    const historyRS = (inner: string): string =>
      `<TravelItineraryHistoryRS xmlns="${SWS_NAMESPACE}" xmlns:stl="${STL_NAMESPACE}" Version="2.4.0">${inner}</TravelItineraryHistoryRS>`;
    const historyError = (message: string): string => historyRS(results('NotProcessed', hostResult('Error', message)));

    // Dentro de una cola, Sabre rechaza el historial de otro PNR (CERT, Q-102) y acepta el del PNR
    // en pantalla (CERT, #167).
    const inside = session.inside;
    const current = inside === undefined ? undefined : queue(inside.key)[inside.index];
    if (current !== undefined && current.locator !== locator) return historyError(NOT_ALLOWED_INSIDE_QUEUE);

    const seeded = histories.get(locator);
    if (seeded !== undefined) return historyRS(`${results('Complete', success)}${seeded.map(historicalInfo).join('')}`);
    if (!pnrs.has(locator)) return historyError(`sabre-client/testing: el PNR ${locator} no está en el fake (qué responde Sabre no está simulado)`);
    const created: QueueFakeHistoryTransaction = { rph: 1, createdAt: longDate(now()), agent: 'AAA', pcc: 'XXXX', receivedFrom: 'SABRE-CLIENT/TESTING' };
    return historyRS(`${results('Complete', success)}${historicalInfo(created)}`);
  };

  // --- Ventas del día ---------------------------------------------------------------------

  /**
   * `DailySalesSummaryRS`. Los errores forzados van en `Header/Results/Error` con `ErrorCode` y
   * `Message`: es la forma que lee el SDK, armada desde el STL. Ningún error real se grabó todavía.
   */
  const dailySalesSummary = (rq: XmlNode, sessionPcc: string): string => {
    const criteria = node(rq.SelectionCriteria) ?? {};
    const requestedPcc = text(criteria.PseudoCityCode);
    const requestedDate = text(criteria.ReportDate);
    calls.push({
      command: 'dailySalesSummary',
      ...(requestedPcc === undefined ? {} : { pcc: requestedPcc }),
      ...(requestedDate === undefined ? {} : { date: requestedDate }),
    });
    const pcc = requestedPcc ?? sessionPcc;
    const date = requestedDate ?? dailySalesDay.format(now());
    const day = dailySales.get(`${pcc} ${date}`) ?? { transactions: [] };
    const namespaces = 'xmlns:asr="http://www.sabre.com/ns/Ticketing/AsrServices/1.0" xmlns:stl="http://services.sabre.com/STL/v01"';
    const resultsXml = (inner: string) => `<asr:Header><stl:Results>${inner}</stl:Results></asr:Header>`;
    const errorXml = (status: string, code: string, message: string) =>
      `<stl:Error type="BusinessLogic" status="${escape(status)}"><stl:System>SABRE-CLIENT-TESTING</stl:System><stl:ErrorCode>${escape(code)}</stl:ErrorCode><stl:Message>${escape(message)}</stl:Message></stl:Error>`;
    if (day.errorCode !== undefined) {
      return `<asr:DailySalesSummaryRS ${namespaces} version="1.2.2">${resultsXml(errorXml('NotProcessed', day.errorCode, `sabre-client/testing: error ${day.errorCode} forzado`))}</asr:DailySalesSummaryRS>`;
    }
    const wanted = text(criteria.DocumentType);
    const transactions = day.transactions.filter((t) => wanted === undefined || t.documentType === wanted || (wanted === 'RFND' && t.documentType === 'RFD'));
    const deferred = day.status === 'deferred' ? { reportId: 'FAKE-REPORT', queryStillRunning: true, ...day.deferred } : undefined;
    const rootAttrs = attrs([
      ['isQueryStillRunning', String(deferred?.queryStillRunning ?? false)],
      ['reportId', deferred?.reportId],
      ['chunkNumber', deferred?.chunkNumber],
      ['maxChunks', deferred?.maxChunks],
    ]);
    const incomplete =
      day.status === 'incomplete' ? errorXml('Incomplete', '0', `The following are the failed transactions : [${(day.failedDocuments ?? []).join(', ')}]`) : '';
    return [
      `<asr:DailySalesSummaryRS ${namespaces} version="1.2.2"${rootAttrs}>`,
      resultsXml(`<stl:Success><stl:System>SABRE-CLIENT-TESTING</stl:System></stl:Success>${incomplete}`),
      `<asr:DSHeader><asr:PseudoCityCode>${escape(pcc)}</asr:PseudoCityCode>${day.agencyName === undefined ? '' : `<asr:AgencyName>${escape(day.agencyName)}</asr:AgencyName>`}</asr:DSHeader>`,
      `<asr:DailySalesReport><asr:ReportDate>${escape(date)}</asr:ReportDate>${transactions.map(transactionXml).join('')}</asr:DailySalesReport>`,
      '</asr:DailySalesSummaryRS>',
    ].join('');
  };

  // --- Escrituras de ADR-034 ---------------------------------------------------------------

  const reservationReply = (result: ReservationUpdateReply, session: Session, token: string): Reply | 'transport' | 'abort' => {
    if (typeof result === 'string') return result;
    if ('payload' in result) return { status: 200, body: envelope(result.action, session.conversationId, token, result.payload, now()) };
    if ('html' in result) return { status: 200, body: result.html };
    return {
      status: 500,
      body: envelope(
        'ErrorRS',
        session.conversationId,
        token,
        `<soap-env:Fault><faultcode>${escape(result.fault.code)}</faultcode><faultstring>${escape(result.fault.text)}</faultstring></soap-env:Fault>`,
      ),
    };
  };

  // --- Despacho --------------------------------------------------------------------------

  const handle = (raw: string): Reply | 'transport' | 'abort' => {
    let document: XmlNode | undefined;
    try {
      document = node(node(parser.parse(raw))?.Envelope);
    } catch {
      document = undefined;
    }
    const header = node(document?.Header);
    const messageHeader = node(header?.MessageHeader);
    const action = text(messageHeader?.Action) ?? '';
    const conversationId = text(messageHeader?.ConversationId) ?? '';
    const token = text(node(header?.Security)?.BinarySecurityToken);
    const body = node(document?.Body);
    const [, payload] = Object.entries(body ?? {}).find(([name]) => !name.startsWith('@')) ?? [];
    const rq = node(payload) ?? {};

    if (action === 'SessionCreateRQ') {
      calls.push({ command: 'open' });
      tokens += 1;
      const newToken = `Shared/IDL:IceSess\\/SessMgr:1\\.0.IDL/Common/!ICESMS\\/FAKE!${tokens}!0`;
      sessions.set(newToken, { conversationId, inside: undefined });
      const version = attr(rq, 'Version') === '2.0.0' ? '2.0.0' : '1.0.0';
      return {
        status: 200,
        body: envelope(
          'SessionCreateRS',
          conversationId,
          newToken,
          `<SessionCreateRS xmlns="http://www.opentravel.org/OTA/2002/11" version="${version}" status="Approved"><ConversationId>${escape(conversationId)}</ConversationId></SessionCreateRS>`,
        ),
      };
    }

    const session = token === undefined ? undefined : sessions.get(token);
    if (session === undefined || token === undefined) return invalidToken(conversationId, token);

    switch (action) {
      case 'SessionCloseRQ':
        calls.push({ command: 'close' });
        sessions.delete(token);
        reservationUpdate.forget(token);
        return reply('SessionCloseRS', session, token, '<SessionCloseRS xmlns="http://www.opentravel.org/OTA/2002/11" version="1" status="Approved"/>');
      case 'OTA_PingRQ': {
        calls.push({ command: 'ping' });
        const echo = text(rq.EchoData) ?? '';
        return reply(
          'OTA_PingRS',
          session,
          token,
          `<OTA_PingRS xmlns="http://www.opentravel.org/OTA/2003/05" TimeStamp="${now().toISOString().slice(0, 19)}Z" Version="1.0.0"><Success/><EchoData>${escape(echo)}</EchoData></OTA_PingRS>`,
        );
      }
      case 'QueueCountLLSRQ':
        calls.push({ command: 'count' });
        return reply('QueueCountLLSRS', session, token, count(session, rq));
      case 'QueueAccessLLSRQ':
        return reply('QueueAccessLLSRS', session, token, access(session, rq));
      case 'QueuePlaceLLSRQ':
        return reply('QueuePlaceLLSRS', session, token, place(session, rq));
      case 'QueueAnalysisLLSRQ':
        return reply('QueueAnalysisLLSRS', session, token, analyze(session, rq));
      case 'TravelItineraryHistoryLLSRQ':
        return reply('TravelItineraryHistoryLLSRS', session, token, history(session, rq));
      case 'TKT_TravelAgencyReportsRQ':
        return reply('TKT_TravelAgencyReportsRS', session, token, dailySalesSummary(rq, text(messageHeader?.CPAId) ?? ''));
      case 'Trip_SearchRQ': {
        const read = node(node(rq.ReadRequests)?.ReservationReadRequest);
        const update = node(node(read?.DateCriteria)?.UpdateDate);
        const pos = node(read?.PosCriteria);
        const returnOptions = node(read?.ReturnOptions);
        const pcc = text(pos?.Pcc);
        calls.push({ command: 'tripSearch', ...(pcc === undefined ? {} : { pcc }) });
        const searchBody = tripSearch({
          ...optional('after', attr(update, 'After')),
          ...optional('before', attr(update, 'Before')),
          ...optional('pcc', pcc),
          ...optional('anyBranch', attr(pos, 'AnyBranch')),
          ...optional('searchType', attr(returnOptions, 'SearchType')),
          ...optional('maxItems', attr(returnOptions, 'MaxItemsReturned')),
        });
        if (searchBody !== undefined) return { status: 200, body: envelope('Trip_SearchRS', session.conversationId, token, searchBody, now()) };
        return {
          status: 500,
          body: envelope(
            'ErrorRS',
            conversationId,
            token,
            '<soap-env:Fault><faultcode>soap-env:Client.InvalidAction</faultcode><faultstring>sabre-client/testing: Trip_SearchRQ no está simulado sin tripSearchTimeZone</faultstring></soap-env:Fault>',
          ),
        };
      }
      case 'GetReservationRQ':
        return reservationReply(reservationUpdate.get(token, rq), session, token);
      case 'UpdateReservationRQ':
        return reservationReply(reservationUpdate.update(token, rq), session, token);
      case 'IgnoreTransactionLLSRQ':
        return reservationReply(reservationUpdate.ignore(token), session, token);
      default:
        return {
          status: 500,
          body: envelope(
            'ErrorRS',
            conversationId,
            token,
            `<soap-env:Fault><faultcode>soap-env:Client.InvalidAction</faultcode><faultstring>sabre-client/testing: ${escape(action)} no está simulado</faultstring></soap-env:Fault>`,
          ),
        };
    }
  };

  const rest = createBookingHandler(
    { ...(options.bookings === undefined ? {} : { bookings: options.bookings }), ...(options.ticketing === undefined ? {} : { ticketing: options.ticketing }) },
    now,
    (command, locator) => calls.push({ command, ...(locator === undefined ? {} : { locator }) }),
  );

  const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    signal?.throwIfAborted();
    const raw = typeof init?.body === 'string' ? init.body : input instanceof Request ? await input.text() : String(init?.body ?? '');
    const url = input instanceof Request ? input.url : String(input);
    const restReply = rest.handle(url, raw);
    if (restReply === 'transport') throw new TypeError('fetch failed (sabre-client/testing: fallo de red forzado)');
    if (restReply === 'abort') throw new DOMException('The operation was aborted. (sabre-client/testing: abort forzado)', 'AbortError');
    if (restReply !== undefined) return restReply;
    const soapReply = handle(raw);
    if (soapReply === 'transport') throw new TypeError('fetch failed (sabre-client/testing: fallo de red forzado)');
    if (soapReply === 'abort') throw new DOMException('The operation was aborted. (sabre-client/testing: abort forzado)', 'AbortError');
    const { status, body } = soapReply;
    return new Response(body, { status, headers: { 'Content-Type': 'text/xml;charset=UTF-8' } });
  };

  return {
    fetch: fakeFetch as typeof fetch,
    locators: (ref) => (queues.get(queueKey(ref)) ?? []).filter((entry) => entry.message === undefined).map((entry) => entry.locator),
    messages: () => (queues.get(MESSAGE_QUEUE) ?? []).map((entry) => [...(entry.message ?? [])]),
    airSegments: (locator) => reservationUpdate.segments(locator),
    ticketing: rest.ticketing,
    get calls() {
      return [...calls];
    },
    get openSessions() {
      return sessions.size;
    },
    expireSessions() {
      sessions.clear();
    },
  };
}

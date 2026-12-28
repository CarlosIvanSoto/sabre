// Search For Itineraries por fecha de modificación (`Trip_SearchRQ` 4.5.0, vista `TripSearchTN`).
// Ver ADR-033, wiki/sources/trip-searchrq-v4-5-0.md y wiki/entities/search-for-itineraries.md.
import type { RequestOptions } from '../air/bargain-finder-max.js';
import { SabreBusinessError, type SabreBusinessErrorOptions, SabreGatewayError } from '../errors/index.js';
import { asArray, type SoapResponse, textOf } from '../http/soap-transport.js';
import { xmlEscape } from '../http/xml-escape.js';
import type { SessionRequest } from '../session/session.js';

export const TRIP_SEARCH_SERVICE = 'tripSearch';
const NAMESPACE = 'http://webservices.sabre.com/triprecord';
/** El tope de una búsqueda síncrona según la guía (el change log dice 500: Q-136). */
export const TRIP_SEARCH_MAX_ITEMS = 800;

export type TripSearchType = 'ACTIVE' | 'INACTIVE' | 'BOTH';

export interface SearchByUpdateDateRequest {
  /** PCC of the search (`PosCriteria/Pcc`), 3 or 4 characters. It goes per operation, without changing the AAA. */
  pcc: string;
  /** Start of the window: an instant, `Date` or ISO 8601 **with** `Z` or an offset. */
  from: Date | string;
  /** End of the window: an instant later than `from`. */
  to: Date | string;
  /**
   * IANA time zone of the PCC, e.g. `'America/Mexico_City'`. **Required, with no default**: Sabre
   * reads `After`/`Before` in local time, without a zone, and the SDK does not know the PCC's.
   */
  timeZone: string;
  /**
   * `true` (default): every PNR that the PCC can see. `false`: only those created by that PCC, so
   * the ones created by another PCC and ticketed by this one are missed (production).
   */
  anyBranch?: boolean;
  /** `ACTIVE` (default), `INACTIVE` (PNRs already purged, "Past Date") or `BOTH`. */
  searchType?: TripSearchType;
  /**
   * `MaxItemsReturned`, 1 to 800. Default: 800. If there are more PNRs than this, Sabre does not
   * truncate: it answers `200206` without a list and the SDK throws `SabreTripSearchError` with
   * `TOO_MANY_RESULTS` (CERT, 2026-11-16). Split the window.
   */
  maxItems?: number;
}

export type SearchByUpdateDateOptions = RequestOptions;

export interface SearchByUpdateDateReservation {
  locator: string;
  /** Only if the view has it. **`TripSearchTN`, the one the SDK sends, does not**: do not rely on it. */
  updatedAt?: string;
  /** `Reservation@PastDate`: a PNR already purged (with `searchType` `INACTIVE` or `BOTH`). */
  pastDate?: boolean;
}

/** A warning of the search: from Sabre, from a `Reservation@Error` or `TIMEZONE_MISMATCH`. */
export interface SearchByUpdateDateWarning {
  /** Sabre's `ErrorCode` (`200005`, `200006`), `RESERVATION_ERROR` or `TIMEZONE_MISMATCH`. */
  code?: string;
  message: string;
}

export interface SearchByUpdateDateResult {
  /**
   * `truncated` if `totalResults > numberResults`, `NumberPages > 1` or the `200006` warning
   * arrives ("Number of results exceeded view limit or requested PNRs limit"). It is not an error:
   * split the window and request again. **It is not what happens when `maxItems` is exceeded**:
   * there Sabre answers `200206` and the SDK throws `TOO_MANY_RESULTS` (CERT, 2026-11-16).
   * `truncated` is for the form that the guide describes, which has not been seen in Sabre yet.
   */
  status: 'complete' | 'truncated';
  pcc: string;
  anyBranch: boolean;
  /**
   * `from` and `to` as UTC instants (ISO with `Z`, to the second) and `after`/`before` exactly as
   * they were sent to Sabre, in the local time of `timeZone`.
   */
  window: { from: string; to: string; after: string; before: string; timeZone: string };
  /** Without duplicates, in response order. */
  reservations: SearchByUpdateDateReservation[];
  numberResults: number;
  totalResults: number;
  warnings: SearchByUpdateDateWarning[];
  /** `eb:Timestamp` of the response, in UTC with `Z`. Basis for the cutoff of the next run. */
  respondedAt: string;
  /**
   * Offset of Sabre's local time at that instant, in minutes (`-360` is UTC-6): the root
   * `TimeStamp` (local, without a zone) minus `eb:Timestamp` (UTC), rounded to 15 min. Missing if
   * the response does not have one of the two.
   */
  sabreLocalOffsetMinutes?: number;
}

/** Why a search failed (ADR-033). */
export type TripSearchErrorReason = 'NO_PRIMARY_CRITERIA' | 'CRITERIA_TOO_WEAK' | 'TOO_MANY_RESULTS' | 'SEARCH_TIMEOUT' | 'PCC_NOT_ACCESSIBLE' | 'UNKNOWN';

export interface SabreTripSearchErrorOptions extends Omit<SabreBusinessErrorOptions, 'service'> {
  reason: TripSearchErrorReason;
  /** `Error@Severity`, as is (`MINOR`, `MODERATE`…). */
  severity?: string;
}

/**
 * An `Errors/Error` of `Trip_SearchRS`. It is a `SabreBusinessError` (`service: 'tripSearch'`) with
 * a typed `reason`; `code`, `severity` and the text (`message`) are Sabre's. It is classified by
 * code and, if there is none, by the text. The errors have not been seen in a real case: the shape
 * comes from the guide, and one with another shape comes as `UNKNOWN`.
 */
export class SabreTripSearchError extends SabreBusinessError {
  override name = 'SabreTripSearchError';
  readonly reason: TripSearchErrorReason;
  readonly severity: string | undefined;

  constructor(message: string, options: SabreTripSearchErrorOptions) {
    super(message, { ...options, service: TRIP_SEARCH_SERVICE });
    this.reason = options.reason;
    this.severity = options.severity;
  }
}

// ---------- Request ----------

const PCC = /^[A-Z0-9]{3,4}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const SEARCH_TYPES: readonly TripSearchType[] = ['ACTIVE', 'INACTIVE', 'BOTH'];

function fail(message: string): never {
  throw new TypeError(`sabre-client: reservation.searchByUpdateDate: ${message}`);
}

function instantOf(value: unknown, field: string): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) fail(`${field} is an invalid Date`);
    return value;
  }
  if (typeof value !== 'string') fail(`${field} must be a Date or an ISO 8601 string with a zone`);
  if (!INSTANT.test(value)) fail(`${field} must be ISO 8601 with Z or an offset (received: ${value}): without a zone it is ambiguous`);
  const time = Date.parse(value);
  if (Number.isNaN(time)) fail(`${field} is not a valid date (received: ${value})`);
  return new Date(time);
}

/** El formateador de `timeZone`; una zona que `Intl` no conoce lanza `TypeError`. */
function formatterOf(timeZone: unknown): Intl.DateTimeFormat {
  if (typeof timeZone !== 'string' || timeZone === '') fail('timeZone is required: the IANA time zone of the PCC, e.g. America/Mexico_City');
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    fail(`timeZone is not a valid IANA time zone (received: ${timeZone})`);
  }
}

/** La hora local de `instant` en la zona del formateador, `YYYY-MM-DDTHH:MM:SS`. */
function localTime(formatter: Intl.DateTimeFormat, instant: Date): string {
  const parts = Object.fromEntries(formatter.formatToParts(instant).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

/** Offset de la zona en `instant`, en minutos (`-360` es UTC-6). */
function offsetMinutes(formatter: Intl.DateTimeFormat, instant: Date): number {
  const seconds = Math.floor(instant.getTime() / 1000) * 1000;
  return Math.round((Date.parse(`${localTime(formatter, instant)}Z`) - seconds) / 60_000);
}

const utcSeconds = (instant: Date) => instant.toISOString().replace(/\.\d{3}Z$/, 'Z');

/** @internal Lo validado del request, con los valores por defecto. */
export interface ResolvedSearchByUpdateDate {
  pcc: string;
  anyBranch: boolean;
  searchType: TripSearchType;
  maxItems: number;
  formatter: Intl.DateTimeFormat;
  window: SearchByUpdateDateResult['window'];
}

/** Valida el request sin red y lo resuelve: `TypeError` si algo no tiene la forma esperada. */
export function resolveSearchByUpdateDateRequest(request: SearchByUpdateDateRequest): ResolvedSearchByUpdateDate {
  if (typeof request !== 'object' || request === null) fail('takes { pcc, from, to, timeZone, anyBranch?, searchType?, maxItems? }');
  const { pcc, anyBranch = true, searchType = 'ACTIVE', maxItems = TRIP_SEARCH_MAX_ITEMS } = request;
  if (typeof pcc !== 'string' || !PCC.test(pcc)) fail('pcc must have 3 or 4 uppercase letters or digits');
  const formatter = formatterOf(request.timeZone);
  const from = instantOf(request.from, 'from');
  const to = instantOf(request.to, 'to');
  if (from.getTime() >= to.getTime()) fail('from must be earlier than to');
  if (typeof anyBranch !== 'boolean') fail('anyBranch must be a boolean');
  if (!SEARCH_TYPES.includes(searchType)) fail(`searchType must be ${SEARCH_TYPES.join(', ')}`);
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > TRIP_SEARCH_MAX_ITEMS) fail(`maxItems must be an integer from 1 to ${TRIP_SEARCH_MAX_ITEMS}`);
  return {
    pcc,
    anyBranch,
    searchType,
    maxItems,
    formatter,
    window: { from: utcSeconds(from), to: utcSeconds(to), after: localTime(formatter, from), before: localTime(formatter, to), timeZone: request.timeZone },
  };
}

/** Cuerpo de `Trip_SearchRQ`. Nunca lleva `ResultAction`: podría colocar los PNR en una cola. */
export function searchByUpdateDatePayload(resolved: ResolvedSearchByUpdateDate): string {
  const { pcc, anyBranch, searchType, maxItems, window } = resolved;
  return [
    `<Trip_SearchRQ Version="4.5.0" xmlns="${NAMESPACE}"><ReadRequests><ReservationReadRequest>`,
    `<DateCriteria><UpdateDate After="${xmlEscape(window.after)}" Before="${xmlEscape(window.before)}"/></DateCriteria>`,
    `<PosCriteria AnyBranch="${anyBranch}"><Pcc>${xmlEscape(pcc)}</Pcc></PosCriteria>`,
    `<ReturnOptions ViewName="TripSearchTN" ResponseFormat="STL" SearchType="${searchType}" MaxItemsReturned="${maxItems}"/>`,
    '</ReservationReadRequest></ReadRequests></Trip_SearchRQ>',
  ].join('');
}

/** Es una lectura: entra en la política de reintentos de transporte. No hay reintentos de negocio. */
export function searchByUpdateDateRequest(resolved: ResolvedSearchByUpdateDate, options: SearchByUpdateDateOptions): SessionRequest {
  return {
    service: TRIP_SEARCH_SERVICE,
    action: 'Trip_SearchRQ',
    payload: searchByUpdateDatePayload(resolved),
    idempotent: true,
    operation: 'reservation.searchByUpdateDate',
    ...options,
  };
}

// ---------- Respuesta ----------

type XmlNode = Record<string, unknown>;

const node = (value: unknown): XmlNode | undefined => {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'object' && first !== null ? (first as XmlNode) : undefined;
};
const attribute = (value: unknown, name: string): string | undefined => {
  const found = node(value)?.[`@${name}`];
  return typeof found === 'string' ? found : undefined;
};
const integer = (value: string | undefined): number | undefined => (value !== undefined && /^\d+$/.test(value.trim()) ? Number(value.trim()) : undefined);
const clean = (value: string) => value.replace(/\s+/g, ' ').trim();

interface TripSearchMessage {
  code?: string;
  severity?: string;
  message: string;
}

/** `Errors/Error` y `Warnings/Warning`, con el código, la severidad y el texto como atributos o elementos. */
function messagesOf(payload: XmlNode): TripSearchMessage[] {
  const entries = [...asArray(node(payload.Errors)?.Error), ...asArray(node(payload.Warnings)?.Warning)];
  return entries.map((entry) => {
    const element = node(entry);
    const code = attribute(entry, 'ErrorCode') ?? attribute(entry, 'Code') ?? textOf(element?.ErrorCode)?.trim();
    const severity = attribute(entry, 'Severity');
    const message = clean(attribute(entry, 'ErrorMessage') ?? attribute(entry, 'Message') ?? textOf(element?.ErrorMessage) ?? textOf(entry) ?? '');
    const found: TripSearchMessage = { message };
    if (code !== undefined && code !== '') found.code = code;
    if (severity !== undefined) found.severity = severity;
    return found;
  });
}

const MAX_EXCEEDED = /max(imum)? number of requested pnrs exceeded/i;
const TRUNCATED = /number of results exceeded/i;
const isMaxExceeded = (message: TripSearchMessage) => message.code === '200005' || MAX_EXCEEDED.test(message.message);
const isTruncation = (message: TripSearchMessage) => message.code === '200006' || TRUNCATED.test(message.message);

const REASONS_BY_CODE: Record<string, TripSearchErrorReason> = {
  '200204': 'NO_PRIMARY_CRITERIA',
  '200205': 'NO_PRIMARY_CRITERIA',
  '200207': 'CRITERIA_TOO_WEAK',
  '200206': 'TOO_MANY_RESULTS',
  '200203': 'SEARCH_TIMEOUT',
  '200208': 'PCC_NOT_ACCESSIBLE',
  '200102': 'PCC_NOT_ACCESSIBLE',
};
const REASONS_BY_TEXT: ReadonlyArray<[RegExp, TripSearchErrorReason]> = [
  [/no primary criteria|no pos criteria/i, 'NO_PRIMARY_CRITERIA'],
  [/criteria too weak/i, 'CRITERIA_TOO_WEAK'],
  [/too many results/i, 'TOO_MANY_RESULTS'],
  [/timeout|timed out/i, 'SEARCH_TIMEOUT'],
  [/empty pcc list/i, 'PCC_NOT_ACCESSIBLE'],
];

/** El `reason` de un error: por código y, si el código no se conoce, por el texto. */
export function tripSearchReasonOf(code: string | undefined, message: string): TripSearchErrorReason {
  const byCode = code === undefined ? undefined : REASONS_BY_CODE[code];
  return byCode ?? REASONS_BY_TEXT.find(([pattern]) => pattern.test(message))?.[1] ?? 'UNKNOWN';
}

function tripSearchError(message: TripSearchMessage, response: SoapResponse, rest: SabreTripSearchError[] = []): SabreTripSearchError {
  const code = message.code ?? 'UNKNOWN';
  const options: SabreTripSearchErrorOptions = { code, reason: tripSearchReasonOf(message.code, message.message), raw: response.raw, errors: rest };
  if (message.severity !== undefined) options.severity = message.severity;
  return new SabreTripSearchError(`${TRIP_SEARCH_SERVICE}: ${code} ${message.message}`.trim(), options);
}

function malformed(detail: string, response: SoapResponse): SabreGatewayError {
  return new SabreGatewayError(`${TRIP_SEARCH_SERVICE}: unrecognized response (${detail})`, { protocol: 'soap', retryable: false, raw: response.raw });
}

/** El `TimeStamp` de la raíz (hora local, sin zona) menos `respondedAt` (UTC), redondeado a 15 min. */
function sabreLocalOffset(payload: XmlNode, respondedAt: string): number | undefined {
  const local = attribute(payload, 'TimeStamp');
  if (local === undefined || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(local)) return undefined;
  const minutes = (Date.parse(`${local}Z`) - Date.parse(respondedAt)) / 60_000;
  if (!Number.isFinite(minutes)) return undefined;
  const rounded = Math.round(minutes / 15) * 15;
  return rounded === 0 ? 0 : rounded;
}

const formatOffset = (minutes: number) => {
  const sign = minutes < 0 ? '-' : '+';
  const absolute = Math.abs(minutes);
  return `UTC${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`;
};

/**
 * Lee `Trip_SearchRS`. Un `Errors/Error` que no es una advertencia de tope lanza
 * `SabreTripSearchError`; `200005` y `200006` van a `warnings` (llegue como `Error` o como
 * `Warning`), y `200006` marca `truncated`.
 */
export function parseSearchByUpdateDateResponse(response: SoapResponse, resolved: ResolvedSearchByUpdateDate): SearchByUpdateDateResult {
  const { payload } = response;
  const messages = messagesOf(payload);
  const notices = messages.filter((message) => isMaxExceeded(message) || isTruncation(message));
  const errors = messages.filter((message) => !notices.includes(message));
  const [first, ...rest] = errors;
  if (first !== undefined)
    throw tripSearchError(
      first,
      response,
      rest.map((error) => tripSearchError(error, response)),
    );

  const list = node(payload.ReservationsList);
  if (list === undefined) throw malformed('Trip_SearchRS without ReservationsList or Errors', response);
  const respondedAt = response.respondedAt;
  if (respondedAt === undefined) throw malformed('without eb:Timestamp', response);

  const warnings: SearchByUpdateDateWarning[] = [
    ...response.warnings.map((warning) => (warning.code === undefined ? { message: warning.message } : { code: warning.code, message: warning.message })),
    ...notices.map((notice) => (notice.code === undefined ? { message: notice.message } : { code: notice.code, message: notice.message })),
  ];

  const seen = new Set<string>();
  const reservations: SearchByUpdateDateReservation[] = [];
  let listed = 0;
  for (const group of asArray(list.Reservations)) {
    for (const reservation of asArray(node(group)?.Reservation)) {
      const locator = attribute(reservation, 'Locator')?.trim();
      if (locator === undefined || locator === '') continue;
      listed += 1;
      const error = attribute(reservation, 'Error');
      if (error !== undefined && error.trim() !== '') warnings.push({ code: 'RESERVATION_ERROR', message: `${locator}: ${clean(error)}` });
      if (seen.has(locator)) continue;
      seen.add(locator);
      const pastDate = attribute(reservation, 'PastDate');
      reservations.push(pastDate === 'true' ? { locator, pastDate: true } : pastDate === 'false' ? { locator, pastDate: false } : { locator });
    }
  }

  const numberResults = integer(attribute(list, 'NumberResults')) ?? listed;
  const totalResults = integer(attribute(list, 'TotalResults')) ?? numberResults;
  const numberPages = integer(attribute(list, 'NumberPages')) ?? 1;
  const truncated = totalResults > numberResults || numberPages > 1 || notices.some(isTruncation);

  const offset = sabreLocalOffset(payload, respondedAt);
  if (offset !== undefined) {
    const expected = offsetMinutes(resolved.formatter, new Date(respondedAt));
    if (offset !== expected) {
      warnings.push({
        code: 'TIMEZONE_MISMATCH',
        message: `Sabre answered in ${formatOffset(offset)} and ${resolved.window.timeZone} is ${formatOffset(expected)} at that instant: the window may be shifted by ${Math.abs(offset - expected)} min`,
      });
    }
  }

  const result: SearchByUpdateDateResult = {
    status: truncated ? 'truncated' : 'complete',
    pcc: resolved.pcc,
    anyBranch: resolved.anyBranch,
    window: resolved.window,
    reservations,
    numberResults,
    totalResults,
    warnings,
    respondedAt,
  };
  if (offset !== undefined) result.sabreLocalOffsetMinutes = offset;
  return result;
}

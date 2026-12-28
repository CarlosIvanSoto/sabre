// `reservation.searchByUpdateDate` en el fake (#251, ADR-033): PNR sembrados por PCC creador, con
// los PCC que los pueden ver y sus instantes de modificación. Solo Web Standard APIs.
import type { TripSearchErrorReason } from '../reservation/search-by-update-date.js';

/** A PNR for `reservation.searchByUpdateDate`. */
export interface QueueFakeTripSearchReservation {
  locator: string;
  /** The PCC that created it: with `anyBranch: false` it is only returned for this PCC. */
  createdBy: string;
  /** Other PCCs that can see it (Branch Access): with `anyBranch: true` it is returned for them too. */
  visibleTo?: readonly string[];
  /**
   * The instants at which it changed (creation, remark, ticket issuance, cancellation…), `Date` or
   * ISO 8601 with a zone. It is returned in a search if any of them falls within the window.
   */
  updatedAt: Date | string | ReadonlyArray<Date | string>;
  /** A PNR already purged ("Past Date"): it is returned with `INACTIVE` or `BOTH`, not with `ACTIVE`. */
  pastDate?: boolean;
}

export interface QueueFakeTripSearch {
  reservations?: readonly QueueFakeTripSearchReservation[];
  /**
   * The view limit. Default: 800 (the guide; the change log says 500). With more results than
   * `maxItems` (and `maxItems` within the limit), it answers `200206` without a list, like Sabre in
   * CERT (2026-11-16), and the SDK throws `TOO_MANY_RESULTS`. Only if `maxItems` is over the limit
   * and the results are too, it returns the first ones with `TotalResults` and the `200006`
   * warning, and the SDK gives `status: 'truncated'`: that case has not been seen in Sabre.
   */
  limit?: number;
  /** Forced errors, in order: each search consumes the first one left. */
  errors?: readonly TripSearchErrorReason[];
}

const LOCATOR = /^[A-Z0-9]{6}$/;
const PCC = /^[A-Z0-9]{3,4}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;
const NAMESPACE = 'http://webservices.sabre.com/triprecord';

/** El error que manda el fake por cada `reason`: código, severidad y texto de la guía. */
const FORCED: Readonly<Record<TripSearchErrorReason, [string, string, string]>> = {
  NO_PRIMARY_CRITERIA: ['200204', 'MINOR', 'There is no primary criteria specified'],
  CRITERIA_TOO_WEAK: ['200207', 'MODERATE', 'Primary criteria too weak – add more specific primary criterion'],
  TOO_MANY_RESULTS: ['200206', 'MODERATE', 'Too many results – specify more data'],
  SEARCH_TIMEOUT: ['200203', 'MODERATE', 'DB search timeout'],
  PCC_NOT_ACCESSIBLE: ['200208', 'MODERATE', 'Empty PCC list after Branch access check'],
  UNKNOWN: ['200202', 'MODERATE', 'Unable to process DB search'],
};

function fail(message: string): never {
  throw new TypeError(`sabre-client/testing: ${message}`);
}

// biome-ignore lint/suspicious/noShadowRestrictedNames: helper local de XML; el `escape` global no se usa.
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function localFormatter(timeZone: string, label: string): Intl.DateTimeFormat {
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
    fail(`${label}: '${timeZone}' is not a valid IANA time zone`);
  }
}

function localOf(formatter: Intl.DateTimeFormat, instant: Date): string {
  const parts = Object.fromEntries(formatter.formatToParts(instant).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

/** Una hora local sin zona como instante en la zona del formateador (dos pasadas por el offset). */
function instantOf(formatter: Intl.DateTimeFormat, local: string): number {
  const wall = Date.parse(`${local.length === 16 ? `${local}:00` : local}Z`);
  let instant = wall;
  for (let pass = 0; pass < 2; pass += 1) instant = wall - (Date.parse(`${localOf(formatter, new Date(instant))}Z`) - Math.floor(instant / 1000) * 1000);
  return instant;
}

interface Seeded {
  locator: string;
  createdBy: string;
  visibleTo: Set<string>;
  updates: number[];
  pastDate: boolean;
}

function toInstant(value: unknown, label: string): number {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.getTime();
  if (typeof value === 'string' && INSTANT.test(value) && !Number.isNaN(Date.parse(value))) return Date.parse(value);
  fail(`${label} must be a Date or an ISO 8601 string with a zone`);
}

/** Lo que el fake necesita de un `Trip_SearchRQ` ya parseado, y lo que devuelve. */
export interface TripSearchFakeRequest {
  after?: string;
  before?: string;
  pcc?: string;
  anyBranch?: string;
  searchType?: string;
  maxItems?: string;
}

/**
 * El manejador de `Trip_SearchRQ`: valida la siembra al crearse y devuelve el cuerpo de
 * `Trip_SearchRS`. `timeZone` es la de `tripSearchTimeZone`; sin ella, el fake no simula la
 * búsqueda.
 */
export function createTripSearchHandler(options: QueueFakeTripSearch | undefined, timeZone: string | undefined, now: () => Date) {
  const formatter = timeZone === undefined ? undefined : localFormatter(timeZone, 'tripSearchTimeZone');
  if (options !== undefined && formatter === undefined) {
    fail('tripSearch needs tripSearchTimeZone: the IANA time zone in which Sabre reads the window, e.g. America/Mexico_City (it has no default)');
  }
  const limit = options?.limit ?? 800;
  if (!Number.isInteger(limit) || limit < 1) fail('tripSearch.limit must be an integer ≥ 1');
  const errors = [...(options?.errors ?? [])];
  for (const [index, reason] of errors.entries()) if (!(reason in FORCED)) fail(`tripSearch.errors[${index}]: '${String(reason)}' is not a Trip Search reason`);
  const seeded: Seeded[] = (options?.reservations ?? []).map((reservation, index) => {
    const label = `tripSearch.reservations[${index}]`;
    if (typeof reservation !== 'object' || reservation === null) fail(`${label} must be an object`);
    if (!LOCATOR.test(reservation.locator)) fail(`${label}.locator must have 6 uppercase alphanumeric characters`);
    if (!PCC.test(reservation.createdBy)) fail(`${label}.createdBy must be a PCC of 3 or 4 uppercase letters or digits`);
    const visibleTo = reservation.visibleTo ?? [];
    for (const pcc of visibleTo) if (!PCC.test(pcc)) fail(`${label}.visibleTo: '${pcc}' is not a PCC`);
    const updatedAt = Array.isArray(reservation.updatedAt) ? reservation.updatedAt : [reservation.updatedAt];
    if (updatedAt.length === 0) fail(`${label}.updatedAt needs at least one instant`);
    return {
      locator: reservation.locator,
      createdBy: reservation.createdBy,
      visibleTo: new Set(visibleTo),
      updates: updatedAt.map((value, at) => toInstant(value, `${label}.updatedAt${Array.isArray(reservation.updatedAt) ? `[${at}]` : ''}`)),
      pastDate: reservation.pastDate === true,
    };
  });

  const errorBody = (code: string, severity: string, message: string) =>
    `<Trip_SearchRS xmlns="${NAMESPACE}"${formatter === undefined ? '' : ` TimeStamp="${localOf(formatter, now())}"`} Version="4.5.0"><Errors><Error ErrorCode="${code}" Severity="${severity}" ErrorMessage="${escape(message)}"/></Errors></Trip_SearchRS>`;

  /** El cuerpo de `Trip_SearchRS`, o `undefined` si el fake no simula la búsqueda (sin zona). */
  return (rq: TripSearchFakeRequest): string | undefined => {
    if (formatter === undefined) return undefined;
    const forced = errors.shift();
    if (forced !== undefined) return errorBody(...FORCED[forced]);
    if (rq.pcc === undefined || rq.pcc === '') return errorBody('200205', 'MINOR', 'There is no POS criteria specified');
    if (rq.after === undefined || rq.before === undefined || !LOCAL.test(rq.after) || !LOCAL.test(rq.before)) {
      return errorBody('200204', 'MINOR', 'There is no primary criteria specified');
    }
    const from = instantOf(formatter, rq.after);
    const to = instantOf(formatter, rq.before);
    const anyBranch = rq.anyBranch === 'true';
    const searchType = rq.searchType ?? 'ACTIVE';
    const asked = Number(rq.maxItems ?? limit);
    const requested = Number.isInteger(asked) && asked > 0 ? asked : limit;
    const cap = Math.min(requested, limit);

    const visible = (pnr: Seeded) => pnr.createdBy === rq.pcc || (anyBranch && pnr.visibleTo.has(rq.pcc ?? ''));
    const ofType = (pnr: Seeded) => (searchType === 'BOTH' ? true : searchType === 'INACTIVE' ? pnr.pastDate : !pnr.pastDate);
    // Supuesto del fake: los dos bordes entran (la guía no lo dice).
    const matches = seeded.filter((pnr) => visible(pnr) && ofType(pnr) && pnr.updates.some((at) => at >= from && at <= to));
    // Como Sabre en CERT (2026-11-16): con más resultados que `MaxItemsReturned`, error sin lista.
    if (requested <= limit && matches.length > requested) {
      return errorBody('200206', 'WARNING', `Too many results - specify more data; wanted: ${requested} , found: ${matches.length}`);
    }
    const shown = matches.slice(0, cap);
    const notices = [
      ...(matches.length > cap
        ? ['<Error ErrorCode="200006" Severity="MINOR" ErrorMessage="Number of results exceeded view limit or requested PNRs limit"/>']
        : []),
      ...(requested > limit && matches.length <= cap
        ? [`<Error ErrorCode="200005" Severity="MINOR" ErrorMessage="Max number of requested PNRs exceeded view limit [${limit}]"/>`]
        : []),
    ];
    const reservations = shown
      .map(
        (pnr) =>
          `<Reservation Locator="${pnr.locator}"${pnr.pastDate ? ' PastDate="true"' : ''}><stl19:GetReservationRS xmlns:stl19="http://webservices.sabre.com/pnrbuilder/v1_19" Version="1.19.0"/></Reservation>`,
      )
      .join('');
    return [
      `<Trip_SearchRS xmlns="${NAMESPACE}" TimeStamp="${localOf(formatter, now())}" Target="Production" Version="4.5.0">`,
      '<Success>Success</Success>',
      notices.length === 0 ? '' : `<Errors>${notices.join('')}</Errors>`,
      `<ReservationsList NumberResults="${shown.length}" NumberPages="1" TotalResults="${matches.length}">`,
      shown.length === 0 ? '<Reservations/>' : `<Reservations>${reservations}</Reservations>`,
      '</ReservationsList></Trip_SearchRS>',
    ].join('');
  };
}

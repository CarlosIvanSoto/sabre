// Las escrituras de ADR-034 en el fake (#270): `GetReservationRQ`, `UpdateReservationRQ` e
// `IgnoreTransactionLLSRQ` (STL 1.19) sobre PNR sembrados con sus segmentos aéreos, para probar
// `session.reservation.confirmAirSegments` y `removeAirSegments` sin red. El fake guarda el estado de cada PNR: lo que
// hace el SDK (`noop`, `SEGMENTS_CHANGED`, `SEGMENT_NOT_FOUND`, `SEGMENT_ID_MISMATCH`,
// `SEGMENT_STATUS_NOT_ALLOWED`, `UNEXPECTED_CHANGE`) sale de releerlo, igual que con Sabre. Ver
// ADR-034. Solo Web
// Standard APIs.

/** A seeded air segment, with the fields that the SDK reads from `Segment/Air` and `Segment/Product`. */
export interface QueueFakeAirSegment {
  /** `Air@id`: the one passed in `expectedSegmentIds` or `segmentIds`. Unique within the PNR. */
  id: string;
  /**
   * `Product@id`: the one that `ProductUpdate op="D"` deletes. Default: the same as `id`, as in the
   * official examples. A different one, or `null` to omit `Product`, is for forcing
   * `SEGMENT_ID_MISMATCH` (ADR-034). Unique within the PNR.
   */
  productId?: string | null;
  /**
   * `Air@sequence`: the order in the itinerary. Default: the position in the list (1, 2…). After a
   * removal, the ones left are renumbered from 1 on, as in the examples.
   */
  sequence?: number;
  /** `ActionCode`: `TK`, `UN`, `HX`, `HK`, `KK`… */
  status: string;
  marketingCarrier?: string;
  flightNumber?: string;
  from?: string;
  to?: string;
  /** Local time without a zone, as Sabre sends it (`'2021-03-30T11:45:00'`). */
  departure?: string;
  arrival?: string;
}

/** A PNR for the ADR-034 writes (`confirmAirSegments` and `removeAirSegments`). */
export interface QueueFakeReservation {
  /** Locator of 6 uppercase alphanumeric characters. */
  locator: string;
  /** The air segments, in PNR order. */
  segments: readonly QueueFakeAirSegment[];
}

/** The `reason` values of `SabreUncertainOutcomeError` that the fake can produce in `UpdateReservationRQ`. */
export type QueueFakeReservationUpdateUncertainReason =
  'TRANSPORT' | 'GATEWAY_5XX' | 'UNPARSEABLE' | 'ABORTED' | 'END_TRANSACTION_PROBLEM' | 'PREVIOUS_ENTRY_ACTIVE';

/**
 * The outcome of an `UpdateReservationRQ`. If not forced, `'applied'`.
 * - `'applied'`: writes and answers `Success` with the PNR: `CONFIRM-ALL` moves the `TK` segments
 *   to `HK`, and each `ProductUpdate op="D"` deletes its segment.
 * - `'notApplied'`: answers `Success` with the PNR unchanged; the SDK warns with `NOT_APPLIED`.
 *   Each removal has its `UpdateResult` with `Status="SUCCESS"`, like the `delete-not-applied`
 *   fixture.
 * - `{ notApplied: { status? } }`: the same, but the `UpdateResult@Status` of each removal is
 *   `status` (e.g. `'FAILED'`), which also adds to `NOT_APPLIED` (ADR-034). It only has an effect
 *   in `removeAirSegments`: `CONFIRM-ALL` has no `UpdateResult`, so in `confirmAirSegments` the
 *   `status` is ignored and it is the same as `'notApplied'`.
 * - `{ sideEffects }`: writes what was requested and also changes segments that nobody requested,
 *   by `Air@id`: `null` deletes it and an `ActionCode` sets that status. For forcing
 *   `UNEXPECTED_CHANGE`, in both methods.
 * - `{ error, removed? }`: an `Errors/Error` from Sabre without `Success`. Without `removed`, it
 *   does not write; with `700432`, `700411`, `700408` and `500810`, the default text is that of the
 *   sources, and then the SDK sends `IgnoreTransactionLLSRQ`. `removed` (`Air@id` ids of removals
 *   requested in that Update) forces a partial removal: those segments are deleted, and the
 *   response has the PNR without them and their `UpdateResult` `SUCCESS`, for `PARTIALLY_APPLIED`.
 * - `{ uncertain, applied? }`: the SDK throws `SabreUncertainOutcomeError` with that `reason`.
 *   `applied` tells whether the change is saved in the fake, to test reading the PNR again.
 *   Default: yes with `END_TRANSACTION_PROBLEM` and no with the others. Only
 *   `END_TRANSACTION_PROBLEM` has the PNR in the response; with the others, `applied: true` leaves
 *   no evidence in it. For example, `PREVIOUS_ENTRY_ACTIVE` answers only `Errors`, so the SDK gives
 *   `PREVIOUS_ENTRY_ACTIVE` all the same (not `PARTIALLY_APPLIED`). The retry in a new session
 *   reveals it: `noop` in `confirmAirSegments`, `SEGMENT_NOT_FOUND` in `removeAirSegments`.
 *
 * The fake does not simulate the AAA: a `700408` (`No PNR in AAA`) only comes if it is forced as
 * `error`.
 */
export type QueueFakeReservationUpdateOutcome =
  | 'applied'
  | 'notApplied'
  | { notApplied: { status?: string } }
  | { sideEffects: Readonly<Record<string, string | null>> }
  | { error: { code: string; message?: string; severity?: string }; removed?: readonly string[] }
  | { uncertain: QueueFakeReservationUpdateUncertainReason; applied?: boolean };

export interface QueueFakeReservationUpdate {
  /** The PNRs that can be read and changed. A locator that was not seeded gives `700226` in the read. */
  reservations?: readonly QueueFakeReservation[];
  /**
   * Forced outcomes, in order: each `UpdateReservationRQ` that arrives consumes the first one left.
   * A `noop` or a `SEGMENTS_CHANGED` does not send an Update, so it does not consume any.
   */
  outcomes?: readonly QueueFakeReservationUpdateOutcome[];
}

/** Lo que el fake registra en `calls`. */
export type ReservationUpdateFakeCommand = 'getReservation' | 'updateReservation' | 'ignoreTransaction';

/**
 * La respuesta del manejador: el payload de un 200 SOAP, un SOAP fault (`status` 500), un 200 que
 * no es SOAP, o un fallo de `fetch` (`'transport'`, `'abort'`).
 */
export type ReservationUpdateReply = { payload: string; action: string } | { fault: { code: string; text: string } } | { html: string } | 'transport' | 'abort';

type XmlNode = Record<string, unknown>;

const LOCATOR = /^[A-Z0-9]{6}$/;
const STATUS = /^[A-Z]{2}$/;
const NAMESPACE = 'http://webservices.sabre.com/pnrbuilder/v1_19';
const SABRE_XML_NAMESPACE = 'http://webservices.sabre.com/sabreXML/2011/10';
const UNCERTAIN_REASONS: ReadonlySet<string> = new Set<QueueFakeReservationUpdateUncertainReason>([
  'TRANSPORT',
  'GATEWAY_5XX',
  'UNPARSEABLE',
  'ABORTED',
  'END_TRANSACTION_PROBLEM',
  'PREVIOUS_ENTRY_ACTIVE',
]);

/** Los textos de las fuentes (fixtures sintéticas de #267) para los códigos conocidos. */
const KNOWN_ERRORS: Readonly<Record<string, string>> = {
  '700226': 'PNR not found, caused by [PNR not found, code: 100123, severity: MODERATE]',
  '700432':
    'Reservation Orchestration Error Caused by: [Unable to cancel segment : Host return not valid response: UNABLE TO CANCEL - AIRLINE DENIES CANCELLATION]',
  '700411': 'The PNR in the AAA has been modified',
  '700408': 'No PNR in AAA',
  '500810': 'UNABLE TO MODIFY - PLEASE IGNORE OR COMMIT CURRENT TRANSACTION',
};

function fail(message: string): never {
  throw new TypeError(`sabre-client/testing: ${message}`);
}

// biome-ignore lint/suspicious/noShadowRestrictedNames: helper local de XML; el `escape` global no se usa.
const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function node(value: unknown): XmlNode | undefined {
  if (Array.isArray(value)) return node(value[0]);
  return typeof value === 'object' && value !== null ? (value as XmlNode) : undefined;
}

function nodes(value: unknown): XmlNode[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map(node).filter((item): item is XmlNode => item !== undefined);
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim();
  const inner = node(value)?.['#text'];
  return typeof inner === 'string' ? inner.trim() : undefined;
}

interface Segment {
  id: string;
  /** `Product@id`, o `undefined` si el segmento no trae `Product`. */
  productId: string | undefined;
  sequence: number;
  status: string;
  fields: Omit<QueueFakeAirSegment, 'id' | 'sequence' | 'status'>;
}

interface Stored {
  locator: string;
  segments: Segment[];
  /** `PNRSequence`: sube con cada escritura guardada. */
  sequence: number;
}

const FIELDS = ['marketingCarrier', 'flightNumber', 'from', 'to', 'departure', 'arrival'] as const;

function toReservation(value: QueueFakeReservation, label: string): Stored {
  if (typeof value !== 'object' || value === null) fail(`${label} must be an object`);
  if (typeof value.locator !== 'string' || !LOCATOR.test(value.locator)) fail(`${label}.locator must have 6 uppercase alphanumeric characters`);
  if (!Array.isArray(value.segments)) fail(`${label}.segments must be a list`);
  const ids = new Set<string>();
  const products = new Set<string>();
  const segments = value.segments.map((segment, index): Segment => {
    const at = `${label}.segments[${index}]`;
    if (typeof segment !== 'object' || segment === null) fail(`${at} must be an object`);
    if (typeof segment.id !== 'string' || segment.id.trim() === '') fail(`${at}.id must be a non-empty string`);
    if (ids.has(segment.id)) fail(`${at}.id '${segment.id}' is repeated in the PNR`);
    ids.add(segment.id);
    if (segment.productId !== undefined && segment.productId !== null && (typeof segment.productId !== 'string' || segment.productId.trim() === '')) {
      fail(`${at}.productId must be a non-empty string or null`);
    }
    const productId = segment.productId === null ? undefined : (segment.productId ?? segment.id);
    if (productId !== undefined) {
      if (products.has(productId)) fail(`${at}.productId '${productId}' is repeated in the PNR`);
      products.add(productId);
    }
    if (typeof segment.status !== 'string' || !STATUS.test(segment.status)) fail(`${at}.status must be an ActionCode of two uppercase letters (TK, HK…)`);
    const sequence = segment.sequence ?? index + 1;
    if (!Number.isInteger(sequence) || sequence < 1) fail(`${at}.sequence must be an integer ≥ 1`);
    const fields: Segment['fields'] = {};
    for (const key of FIELDS) {
      const found = segment[key];
      if (found === undefined) continue;
      if (typeof found !== 'string' || found === '') fail(`${at}.${key} must be a non-empty string`);
      fields[key] = found;
    }
    return { id: segment.id, productId, sequence, status: segment.status, fields };
  });
  return { locator: value.locator, segments, sequence: 1 };
}

function toOutcome(value: unknown, label: string): QueueFakeReservationUpdateOutcome {
  if (value === 'applied' || value === 'notApplied') return value;
  if (typeof value === 'object' && value !== null) {
    if ('error' in value) {
      const error = node((value as { error: unknown }).error);
      if (error === undefined || typeof error.code !== 'string' || error.code === '') fail(`${label}.error needs a code`);
      if (error.message !== undefined && typeof error.message !== 'string') fail(`${label}.error.message must be a string`);
      if (error.severity !== undefined && typeof error.severity !== 'string') fail(`${label}.error.severity must be a string`);
      const { removed } = value as { removed?: unknown };
      if (removed !== undefined && (!Array.isArray(removed) || removed.length === 0 || !removed.every((id) => typeof id === 'string' && id !== ''))) {
        fail(`${label}.removed must be a non-empty list of ids`);
      }
      return value as QueueFakeReservationUpdateOutcome;
    }
    if ('notApplied' in value) {
      const notApplied = node((value as { notApplied: unknown }).notApplied);
      if (notApplied === undefined) fail(`${label}.notApplied must be an object`);
      if (notApplied.status !== undefined && (typeof notApplied.status !== 'string' || notApplied.status === ''))
        fail(`${label}.notApplied.status must be a non-empty string`);
      return value as QueueFakeReservationUpdateOutcome;
    }
    if ('sideEffects' in value) {
      const effects = node((value as { sideEffects: unknown }).sideEffects);
      if (effects === undefined || Object.keys(effects).length === 0) fail(`${label}.sideEffects must be an object with at least one id`);
      for (const [id, status] of Object.entries(effects)) {
        if (status !== null && (typeof status !== 'string' || !STATUS.test(status)))
          fail(`${label}.sideEffects['${id}'] must be null or an ActionCode of two uppercase letters`);
      }
      return value as QueueFakeReservationUpdateOutcome;
    }
    if ('uncertain' in value) {
      const { uncertain, applied } = value as { uncertain: unknown; applied?: unknown };
      if (!UNCERTAIN_REASONS.has(String(uncertain))) fail(`${label}.uncertain must be one of ${[...UNCERTAIN_REASONS].join(' | ')}`);
      if (applied !== undefined && typeof applied !== 'boolean') fail(`${label}.applied must be a boolean`);
      return value as QueueFakeReservationUpdateOutcome;
    }
  }
  fail(`${label} must be 'applied', 'notApplied', { notApplied }, { sideEffects }, { error } or { uncertain }`);
}

const segmentXml = (segment: Segment): string => {
  const { fields } = segment;
  const element = (name: string, value: string | undefined) => (value === undefined ? '' : `<stl19:${name}>${escape(value)}</stl19:${name}>`);
  return [
    `<stl19:Segment sequence="${segment.sequence}" id="${escape(segment.id)}">`,
    `<stl19:Air id="${escape(segment.id)}" sequence="${segment.sequence}">`,
    element('DepartureAirport', fields.from),
    element('ArrivalAirport', fields.to),
    element('MarketingAirlineCode', fields.marketingCarrier),
    element('MarketingFlightNumber', fields.flightNumber),
    element('DepartureDateTime', fields.departure),
    element('ArrivalDateTime', fields.arrival),
    element('FlightNumber', fields.flightNumber),
    element('ActionCode', segment.status),
    '</stl19:Air>',
    segment.productId === undefined ? '' : `<stl19:Product id="${escape(segment.productId)}"/>`,
    '</stl19:Segment>',
  ].join('');
};

const reservationXml = (pnr: Stored, segments: readonly Segment[] = pnr.segments): string =>
  [
    '<stl19:Reservation numberInParty="1" numberOfInfants="0" NumberInSegment="1">',
    `<stl19:BookingDetails><stl19:RecordLocator>${pnr.locator}</stl19:RecordLocator><stl19:PNRSequence>${pnr.sequence}</stl19:PNRSequence>`,
    `<stl19:UpdateToken>sabre-client-testing-${pnr.locator}-${pnr.sequence}</stl19:UpdateToken></stl19:BookingDetails>`,
    '<stl19:PassengerReservation>',
    segments.length === 0 ? '<stl19:Segments/>' : `<stl19:Segments>${segments.map(segmentXml).join('')}</stl19:Segments>`,
    '</stl19:PassengerReservation></stl19:Reservation>',
  ].join('');

const errorXml = (code: string, message: string, severity: string) =>
  `<stl19:Errors><stl19:Error><stl19:Code>${escape(code)}</stl19:Code><stl19:Message>${escape(message)}</stl19:Message><stl19:Severity>${escape(severity)}</stl19:Severity></stl19:Error></stl19:Errors>`;

const root = (name: 'GetReservationRS' | 'UpdateReservationRS', inner: string) =>
  `<stl19:${name} xmlns:stl19="${NAMESPACE}" Version="1.19.0">${inner}</stl19:${name}>`;

const notSimulated = (detail: string): ReservationUpdateReply => ({
  fault: { code: 'soap-env:Client.InvalidAction', text: `sabre-client/testing: ${detail} is not simulated` },
});

/**
 * El manejador de las escrituras de ADR-034: valida la siembra al crearse. `session` es la clave
 * de la sesión SOAP: el PNR que leyó cada sesión es el que modifica su `UpdateReservationRQ`.
 */
export function createReservationUpdateHandler(
  options: QueueFakeReservationUpdate | undefined,
  record: (call: { command: ReservationUpdateFakeCommand; locator?: string; receivedFrom?: string }) => void,
) {
  if (options !== undefined && (typeof options !== 'object' || options === null)) fail('reservationUpdate must be an object');
  const stored = new Map<string, Stored>();
  for (const [index, value] of (options?.reservations ?? []).entries()) {
    const label = `reservationUpdate.reservations[${index}]`;
    const pnr = toReservation(value, label);
    if (stored.has(pnr.locator)) fail(`${label}: PNR ${pnr.locator} is seeded twice`);
    stored.set(pnr.locator, pnr);
  }
  const outcomes = (options?.outcomes ?? []).map((outcome, index) => toOutcome(outcome, `reservationUpdate.outcomes[${index}]`));
  /** El PNR que leyó cada sesión (lo que Sabre tendría en el AAA). */
  const read = new Map<string, string>();

  /** `CONFIRM-ALL`: los `TK` pasan a `HK`. */
  const confirmAll = (segments: readonly Segment[]) => segments.map((segment) => (segment.status === 'TK' ? { ...segment, status: 'HK' } : segment));
  /** `ProductUpdate op="D"`: borra el segmento con ese `Product@id`. */
  const remove = (productId: string) => (segments: readonly Segment[]) => segments.filter((segment) => segment.productId !== productId);
  /** Después de una baja, los que quedan se renumeran de 1 en adelante (como en los ejemplos de Delete). */
  const renumber = (segments: readonly Segment[]) =>
    [...segments].sort((a, b) => a.sequence - b.sequence).map((segment, index) => ({ ...segment, sequence: index + 1 }));

  const get = (session: string, rq: XmlNode): ReservationUpdateReply => {
    const locator = text(rq.Locator) ?? '';
    record({ command: 'getReservation', ...(locator === '' ? {} : { locator }) });
    const pnr = stored.get(locator);
    if (pnr === undefined) {
      read.delete(session);
      return { action: 'GetReservationRS', payload: root('GetReservationRS', errorXml('700226', KNOWN_ERRORS['700226']!, 'MODERATE')) };
    }
    read.set(session, locator);
    return { action: 'GetReservationRS', payload: root('GetReservationRS', reservationXml(pnr)) };
  };

  const update = (session: string, rq: XmlNode): ReservationUpdateReply => {
    const list = node(rq.ReservationUpdateList);
    const from = node(list?.ReceivedFrom);
    const receivedFrom = text(from?.Name) ?? text(from?.AgentName);
    const locator = read.get(session);
    record({ command: 'updateReservation', ...(locator === undefined ? {} : { locator }), ...(receivedFrom === undefined ? {} : { receivedFrom }) });
    const pnr = locator === undefined ? undefined : stored.get(locator);
    if (pnr === undefined) return notSimulated('UpdateReservationRQ without a previous GetReservationRQ in the session');
    if (text(node(rq.RequestType)?.['@commitTransaction']) !== 'true') return notSimulated('UpdateReservationRQ without commitTransaction="true"');

    const steps: ((segments: readonly Segment[]) => Segment[])[] = [];
    /** Las bajas pedidas, en orden: cada una lleva su `UpdateResult` en `Results`; `CONFIRM-ALL` no trae ninguno (como el ejemplo). */
    const deletes: { updateId: string; id: string; productId: string }[] = [];
    let items = 0;
    for (const item of nodes(list?.ReservationUpdateItem)) {
      items += 1;
      const updateId = text(item['@UpdateId']) ?? String(items);
      const product = node(item.ProductUpdate);
      if (text(node(item.AirItineraryUpdate)?.Action) === 'CONFIRM-ALL') {
        steps.push(confirmAll);
      } else if (product !== undefined && text(product['@op']) === 'D') {
        const productId = text(product['@id']) ?? '';
        const target = pnr.segments.find((segment) => segment.productId === productId);
        if (target === undefined) return notSimulated(`ProductUpdate op="D" of a segment that is not in the PNR ('${productId}')`);
        steps.push(remove(productId));
        deletes.push({ updateId, id: target.id, productId });
      } else {
        return notSimulated('that ReservationUpdateItem');
      }
    }
    if (steps.length === 0) return notSimulated('UpdateReservationRQ without ReservationUpdateItem');

    const outcome = outcomes.shift() ?? 'applied';
    const save = (segments: Segment[], renumbered: boolean) => {
      pnr.segments = renumbered ? renumber(segments) : segments;
      pnr.sequence += 1;
    };
    const apply = () =>
      save(
        steps.reduce<Segment[]>((current, step) => step(current), [...pnr.segments]),
        deletes.length > 0,
      );
    const resultsXml = (statusOf: (remove: (typeof deletes)[number]) => string | undefined = () => 'SUCCESS') => {
      const results = deletes.flatMap((item) => {
        const status = statusOf(item);
        return status === undefined
          ? []
          : [`<stl19:UpdateResult UpdateId="${escape(item.updateId)}" Status="${escape(status)}"><stl19:Item op="D"/></stl19:UpdateResult>`];
      });
      return results.length === 0 ? '<stl19:Results/>' : `<stl19:Results>${results.join('')}</stl19:Results>`;
    };
    const success = (inner = '', results = resultsXml()) => ({
      action: 'UpdateReservationRS',
      payload: root('UpdateReservationRS', `<stl19:Success>OK</stl19:Success>${inner}${reservationXml(pnr)}${results}`),
    });

    if (outcome === 'applied') {
      apply();
      return success();
    }
    if (outcome === 'notApplied') return success();
    if ('notApplied' in outcome) {
      const status = outcome.notApplied.status ?? 'SUCCESS';
      return success(
        '',
        resultsXml(() => status),
      );
    }
    if ('sideEffects' in outcome) {
      const effects = Object.entries(outcome.sideEffects);
      const missing = effects.find(([id]) => !pnr.segments.some((segment) => segment.id === id));
      if (missing !== undefined) return notSimulated(`sideEffects of a segment that is not in the PNR ('${missing[0]}')`);
      const requested = steps.reduce<Segment[]>((current, step) => step(current), [...pnr.segments]);
      const effect = new Map(effects);
      const changed = requested.flatMap((segment) => {
        const status = effect.get(segment.id);
        if (status === undefined) return [segment];
        return status === null ? [] : [{ ...segment, status }];
      });
      save(changed, deletes.length > 0 || effects.some(([, status]) => status === null));
      return success();
    }
    if ('error' in outcome) {
      const { code, message, severity } = outcome.error;
      const errors = errorXml(code, message ?? KNOWN_ERRORS[code] ?? 'sabre-client/testing: forced error', severity ?? 'MODERATE');
      if (outcome.removed === undefined) return { action: 'UpdateReservationRS', payload: root('UpdateReservationRS', errors) };
      // Baja parcial (precisión 12): solo las bajas de `removed` quedan guardadas.
      const removed = new Set(outcome.removed);
      const outside = [...removed].find((id) => !deletes.some((item) => item.id === id));
      if (outside !== undefined) return notSimulated(`removed with an id that is not a removal of that Update ('${outside}')`);
      save(
        pnr.segments.filter((segment) => !removed.has(segment.id)),
        true,
      );
      return {
        action: 'UpdateReservationRS',
        payload: root('UpdateReservationRS', `${errors}${reservationXml(pnr)}${resultsXml((item) => (removed.has(item.id) ? 'SUCCESS' : undefined))}`),
      };
    }
    const { uncertain: reason } = outcome;
    if (outcome.applied ?? reason === 'END_TRANSACTION_PROBLEM') apply();
    switch (reason) {
      case 'TRANSPORT':
        return 'transport';
      case 'ABORTED':
        return 'abort';
      case 'GATEWAY_5XX':
        return { fault: { code: 'soap-env:Server.SystemError', text: 'sabre-client/testing: forced 500' } };
      case 'UNPARSEABLE':
        return { html: '<html>sabre-client/testing: forced unreadable body</html>' };
      case 'END_TRANSACTION_PROBLEM':
        // Supuesto del fake: no hay fuente del texto de un `Success` con `Errors` (precisión 3).
        return success(errorXml('END_TRANSACTION_PROBLEM', 'sabre-client/testing: forced Success with Errors', 'MODERATE'));
      case 'PREVIOUS_ENTRY_ACTIVE':
        return { action: 'UpdateReservationRS', payload: root('UpdateReservationRS', errorXml('PREVIOUS_ENTRY_ACTIVE', 'PREVIOUS ENTRY ACTIVE', 'MODERATE')) };
    }
  };

  const ignore = (session: string): ReservationUpdateReply => {
    record({ command: 'ignoreTransaction' });
    read.delete(session);
    return {
      action: 'IgnoreTransactionRS',
      payload: `<IgnoreTransactionRS xmlns="${SABRE_XML_NAMESPACE}" xmlns:stl="http://services.sabre.com/STL/v01" Version="2.0.0"><stl:ApplicationResults status="Complete"><stl:Success/></stl:ApplicationResults></IgnoreTransactionRS>`,
    };
  };

  /** Los segmentos aéreos actuales de un PNR sembrado, o `undefined` si no está. */
  const segments = (locator: string): QueueFakeAirSegment[] | undefined =>
    stored.get(locator)?.segments.map((segment) => ({
      id: segment.id,
      ...(segment.productId === segment.id ? {} : { productId: segment.productId ?? null }),
      sequence: segment.sequence,
      status: segment.status,
      ...segment.fields,
    }));

  return { get, update, ignore, segments, forget: (session: string) => read.delete(session) };
}

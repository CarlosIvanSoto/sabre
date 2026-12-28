// Get Queue Count (`QueueCountLLSRQ` 2.2.1). Ver ADR-018
// (punto 2) y wiki/entities/queue-management.md (Get Queue Count y respuestas reales).
import type { RequestOptions } from '../air/bargain-finder-max.js';
import { SabreGatewayError, type SabreWarning } from '../errors/index.js';
import { asArray, respondedAtField, type SoapResponse } from '../http/soap-transport.js';
import type { SessionRequest } from '../session/session.js';
import { type QueueSelection, selectionXml } from './queue-access.js';
import { type QueueRange, type QueueRef, queueIdentifierXml, toQueueRef } from './queue-ref.js';

export const QUEUE_COUNT_SERVICE = 'queueCount';
const NAMESPACE = 'http://webservices.sabre.com/sabreXML/2011/10';

export interface QueueCountRequest {
  /** PCC whose queues are counted. Default: the session's. */
  pcc?: string;
  /** Count only this queue (`QC/<PCC><queue>`). It cannot be combined with `range`. */
  queue?: QueueRef;
  /**
   * Count a range of queues (`QC/<PCC>1-25`). It cannot be combined with `queue`. The response has
   * every queue in the range, including the empty ones, with `count: 0`.
   */
  range?: QueueRange;
  /**
   * Up to 8 filters, as in `access`: only the PNRs that meet them are counted
   * (`QC/<PCC>20‡QD-08NOV`). The host accepts any function (`QD`, `AK`, `AL`, `PI`, `AC`… and
   * combinations); an invalid criterion comes as a `SabreBusinessError` (e.g.
   * `INVALID PLACING AGENT`). It needs `queue`: without a queue, Sabre answers
   * `QUEUE SELECTED NOT VALID OR CLOSED`, and with `range`, `KEYS NOT ALLOWED` (#213), so the SDK
   * rejects it first with `TypeError`.
   */
  selection?: readonly QueueSelection[];
}

export type QueueCountOptions = RequestOptions;

/** A queue with messages or PNRs. */
export interface QueueCount {
  queue: QueueRef;
  count: number;
}

/**
 * `AdditionalQueueInfo` (since 2.2.0): extra information about a queue, such as its transfer to
 * another queue or PCC (`FreeText="IS TRANSFERRED TO"`). It is typed from the design: no real
 * response has had it yet (#213), so the values come exactly as they arrive, without
 * interpretation.
 */
export interface QueueAdditionalInfo {
  /** The queue whose `QueueIdentifier` it came in, if it came inside one. */
  queue?: QueueRef;
  /** `@FreeText`, e.g. `"IS TRANSFERRED TO"`. */
  freeText?: string;
  /** `@PseudoCityCode`. */
  pseudoCityCode?: string;
  /** `@QueueNumber`, exactly as it arrived. */
  queueNumber?: string;
}

export interface QueueCountResponse {
  /**
   * The queues in the response, in Sabre's order. Without `range`, Sabre does not list the empty
   * ones; with `range`, it lists every queue in the range, the empty ones with `count: 0`. With
   * `queue`, it returns only that one (with `count: 0` if it is empty or if no PNR meets
   * `selection`).
   */
  queues: QueueCount[];
  /** The `AdditionalQueueInfo` items of the response, if there are any. */
  additionalInfo?: QueueAdditionalInfo[];
  /**
   * The `Totals` by `Type`: `MESSAGES`, `SPECIALS` and `PNRS`. If Sabre does not send one of them,
   * it is `undefined`. Without filters they are the PCC's, and with `range`, the range's. With
   * `queue` and without `selection`, Sabre does not send `Totals` (CERT and production, #213).
   *
   * `unfiltered` comes from a `Totals` without `Type`, which Sabre sends only with `selection` and
   * the design does not mention: how many PNRs the queue has without the filter (the host's
   * `1 MATCHING PNRS OUT OF 80`, #213).
   */
  totals: { messages?: number; specials?: number; pnrs?: number; unfiltered?: number };
  /**
   * `QueueInfo@DateTime` exactly as it arrived, without a year (`"06-25T09:46"`): the host time of
   * the count. It is something that already happened, so the year is resolved backward from a
   * reference date.
   */
  countedAt?: string;
  /** The `stl:Warning` items of the response. They do not throw. */
  warnings: SabreWarning[];
  /**
   * `eb:Timestamp` of Sabre's response, in ISO 8601 UTC (`"2026-11-06T17:34:16Z"`). Unlike the host
   * dates, it has a year and a zone. Missing if Sabre does not send it.
   */
  respondedAt?: string;
}

const TOTAL_TYPES = { MESSAGES: 'messages', SPECIALS: 'specials', PNRS: 'pnrs' } as const;

/** Lo que filtra un `count`, ya validado: la cola o el rango, y los `Selection`. */
export interface QueueCountTarget {
  queue?: QueueRef;
  range?: QueueRange;
  selection?: readonly QueueSelection[];
}

/**
 * Cuerpo de `QueueCountRQ`: todo el PCC, una cola o un rango, con los `Selection` como hermanos de
 * `QueueInfo` (design 2.2.1).
 */
export function queueCountPayload(pcc: string, target: QueueCountTarget = {}): string {
  return `<QueueCountRQ Version="2.2.1" xmlns="${NAMESPACE}"><QueueInfo>${queueIdentifierXml(pcc, target)}</QueueInfo>${selectionXml(target.selection ?? [])}</QueueCountRQ>`;
}

/** `QueueCountLLSRQ` es una lectura: se reintenta ante `USG_*_BUSY`, transitorios y red. */
export function queueCountRequest(pcc: string, options: QueueCountOptions, target: QueueCountTarget = {}): SessionRequest {
  return {
    service: QUEUE_COUNT_SERVICE,
    action: 'QueueCountLLSRQ',
    payload: queueCountPayload(pcc, target),
    idempotent: true,
    operation: 'queue.count',
    ...options,
  };
}

/**
 * Normaliza un `Count` de Sabre a número. Llega con relleno de puntos, como en la documentación
 * (`"....261"`), o sin él, como en las respuestas reales (`"6"`). Devuelve `undefined` si no es
 * un entero con ese formato.
 */
export function parseHostCount(value: string | undefined): number | undefined {
  const match = /^[.\s]*(\d+)\s*$/.exec(value ?? '');
  return match === null ? undefined : Number(match[1]);
}

type XmlNode = Record<string, unknown>;

function attribute(node: unknown, name: string): string | undefined {
  const value = (node as XmlNode | undefined)?.[`@${name}`];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Lee `QueueCountRS`. Si falta una sección, queda vacía o en `undefined`. Un `Number` o un `Count`
 * que no se puede leer es una respuesta que el SDK no entiende: lanza `SabreGatewayError` antes
 * que devolver una cuenta equivocada.
 */
export function parseQueueCountResponse(response: SoapResponse): QueueCountResponse {
  const queues: QueueCount[] = [];
  const additionalInfo: QueueAdditionalInfo[] = [];
  let countedAt: string | undefined;
  // El design no deja claro si `AdditionalQueueInfo` es hijo de `QueueIdentifier` o hermano: se lee
  // en los dos lugares, y también al nivel de `QueueInfo` por si acaso.
  additionalInfo.push(...readAdditionalInfo(response.payload.AdditionalQueueInfo));
  for (const info of asArray(response.payload.QueueInfo)) {
    countedAt ??= nonEmpty(attribute(info, 'DateTime'));
    additionalInfo.push(...readAdditionalInfo((info as XmlNode).AdditionalQueueInfo));
    for (const identifier of asArray((info as XmlNode).QueueIdentifier)) {
      // `Number` trae las numéricas y las alfabéticas ("400", "S"); `Name`, las colas con nombre
      // (ADR-028). Las respuestas reales solo traen `Number`, pero se lee igual que en place.
      const number = attribute(identifier, 'Number');
      const name = nonEmpty(attribute(identifier, 'Name'));
      const queue: QueueRef | undefined = number === undefined && name !== undefined ? { name } : toQueueRef(number);
      const count = parseHostCount(attribute(identifier, 'Count'));
      if (queue === undefined || count === undefined) {
        throw malformed(`QueueIdentifier with Number="${number ?? ''}" and Count="${attribute(identifier, 'Count') ?? ''}"`, response);
      }
      queues.push({ queue, count });
      additionalInfo.push(...readAdditionalInfo((identifier as XmlNode).AdditionalQueueInfo, queue));
    }
  }

  const totals: QueueCountResponse['totals'] = {};
  for (const total of asArray(response.payload.Totals)) {
    const type = attribute(total, 'Type');
    const key = type === undefined ? 'unfiltered' : TOTAL_TYPES[type.toUpperCase() as keyof typeof TOTAL_TYPES];
    if (key === undefined) continue;
    const count = parseHostCount(attribute(total, 'Count'));
    if (count === undefined) throw malformed(`Totals ${key} with Count="${attribute(total, 'Count') ?? ''}"`, response);
    totals[key] = count;
  }

  return {
    queues,
    ...(additionalInfo.length === 0 ? {} : { additionalInfo }),
    totals,
    ...(countedAt === undefined ? {} : { countedAt }),
    warnings: response.warnings,
    ...respondedAtField(response.raw),
  };
}

function readAdditionalInfo(value: unknown, queue?: QueueRef): QueueAdditionalInfo[] {
  return asArray(value).map((element) => {
    const freeText = nonEmpty(attribute(element, 'FreeText'));
    const pseudoCityCode = nonEmpty(attribute(element, 'PseudoCityCode'));
    const queueNumber = nonEmpty(attribute(element, 'QueueNumber'));
    return {
      ...(queue === undefined ? {} : { queue }),
      ...(freeText === undefined ? {} : { freeText }),
      ...(pseudoCityCode === undefined ? {} : { pseudoCityCode }),
      ...(queueNumber === undefined ? {} : { queueNumber }),
    };
  });
}

function malformed(detail: string, response: SoapResponse): SabreGatewayError {
  return new SabreGatewayError(`${QUEUE_COUNT_SERVICE}: unrecognized response (${detail})`, {
    protocol: 'soap',
    status: response.status,
    retryable: false,
    raw: response.raw,
  });
}

function nonEmpty(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text === undefined || text === '' ? undefined : text;
}

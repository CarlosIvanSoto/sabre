// Get Queue Activity (`QueueAnalysisLLSRQ` 2.0.0). Ver
// ADR-027 (A1),
// wiki/sources/get-queue-activity-v2-0-0-design.md y wiki/entities/queue-management.md.
import type { RequestOptions } from '../air/bargain-finder-max.js';
import { SabreGatewayError, type SabreWarning } from '../errors/index.js';
import { asArray, respondedAtField, type SoapResponse } from '../http/soap-transport.js';
import type { SessionRequest } from '../session/session.js';
import { parseHostCount } from './queue-count.js';
import { type QueueRange, type QueueRef, queueIdentifierXml, toQueueRef } from './queue-ref.js';

export const QUEUE_ACTIVITY_SERVICE = 'queueAnalysis';
const NAMESPACE = 'http://webservices.sabre.com/sabreXML/2011/10';

export interface QueueActivityRequest {
  /** PCC whose queues are analyzed. Default: the session's. */
  pcc?: string;
  /** Analyze only this queue (`QA/<PCC><queue>`). It cannot be combined with `range`. */
  queue?: QueueRef;
  /**
   * Analyze a range of queues (`QA/<PCC>1-25`). It cannot be combined with `queue`. The response
   * has every queue in the range, including those with all their counters at 0.
   */
  range?: QueueRange;
}

export type QueueActivityOptions = RequestOptions;

/**
 * The eight counters of Get Queue Activity, with Sabre's names. The host's `QA` screen shows them
 * in columns (`ON Q`, `REMOVD`, …). No source says since when they count: the SDK returns them
 * without interpreting them.
 */
export interface QueueActivityCounters {
  /** `NumMessages`: the messages or PNRs that are on the queue today (`ON Q`). */
  numMessages: number;
  /** `Ended`: the ones ended on the queue. */
  ended: number;
  /** `Ignored`: the ones ignored (`I`). */
  ignored: number;
  /** `Moved`: the ones moved to another queue. */
  moved: number;
  /** `Removed`: the ones removed from the queue (`QR`). */
  removed: number;
  /** `Transferred`: the ones transferred. */
  transferred: number;
  /** `LeftMessageToContact`: the ones with a message left for the contact. */
  leftMessageToContact: number;
  /** `UnableToReach`: the ones whose contact could not be reached. */
  unableToReach: number;
}

/** The counters of a queue. Sabre also lists empty queues that have counters. */
export interface QueueActivity extends QueueActivityCounters {
  /** The queue, as in `count`: `400`, `'S'` or `{ name }`. It is passed as is to the other operations. */
  queue: QueueRef;
}

export interface QueueActivityResponse {
  /**
   * The queues in the response, in Sabre's order. Without filters, Sabre omits those with all their
   * counters at 0; with `range`, it returns every queue in the range, and with `queue`, only that
   * one (CERT and production, #213).
   */
  queues: QueueActivity[];
  /**
   * `Totals`: the eight counters added up for the PCC, or for the range with `range`. With `queue`,
   * Sabre does not send `Totals` and it is `undefined` (#213).
   */
  totals?: QueueActivityCounters;
  /**
   * `QueueInfo@DateTime` exactly as it arrived, without a year (`"11-06T11:33"`): the host time of
   * the analysis. It is something that already happened, so the year is resolved backward, like
   * `countedAt`.
   */
  analyzedAt?: string;
  /** The `stl:Warning` items of the response. They do not throw. */
  warnings: SabreWarning[];
  /** `eb:Timestamp` of Sabre's response, in ISO 8601 UTC. Missing if Sabre does not send it. */
  respondedAt?: string;
}

/** Elemento de Sabre → contador. */
const COUNTERS: ReadonlyArray<[string, keyof QueueActivityCounters]> = [
  ['NumMessages', 'numMessages'],
  ['Ended', 'ended'],
  ['Ignored', 'ignored'],
  ['Moved', 'moved'],
  ['Removed', 'removed'],
  ['Transferred', 'transferred'],
  ['LeftMessageToContact', 'leftMessageToContact'],
  ['UnableToReach', 'unableToReach'],
];

/** Cuerpo de `QueueAnalysisRQ`: todo el PCC (`QA/<PCC>`), una cola o un rango. */
export function queueActivityPayload(pcc: string, target: { queue?: QueueRef; range?: QueueRange } = {}): string {
  return `<QueueAnalysisRQ Version="2.0.0" xmlns="${NAMESPACE}"><QueueInfo>${queueIdentifierXml(pcc, target)}</QueueInfo></QueueAnalysisRQ>`;
}

/**
 * `QueueAnalysisLLSRQ` es una lectura: se reintenta ante `USG_*_BUSY`, transitorios y red. No pide
 * duty code 9, aunque el sample lo diga (CERT y producción, Q-098).
 */
export function queueActivityRequest(pcc: string, options: QueueActivityOptions, target: { queue?: QueueRef; range?: QueueRange } = {}): SessionRequest {
  return {
    service: QUEUE_ACTIVITY_SERVICE,
    action: 'QueueAnalysisLLSRQ',
    payload: queueActivityPayload(pcc, target),
    idempotent: true,
    operation: 'queue.activity',
    ...options,
  };
}

type XmlNode = Record<string, unknown>;

function attribute(node: unknown, name: string): string | undefined {
  const value = (Array.isArray(node) ? node[0] : (node as XmlNode | undefined))?.[`@${name}`];
  return typeof value === 'string' ? value : undefined;
}

function nonEmpty(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text === undefined || text === '' ? undefined : text;
}

/**
 * Lee `QueueAnalysisRS`. Un `Number` que no se puede leer, o un contador que falta o no es un
 * entero, es una respuesta que el SDK no entiende: lanza `SabreGatewayError` antes que devolver un
 * contador equivocado.
 */
export function parseQueueActivityResponse(response: SoapResponse): QueueActivityResponse {
  const queues: QueueActivity[] = [];
  let analyzedAt: string | undefined;
  for (const info of asArray(response.payload.QueueInfo)) {
    analyzedAt ??= nonEmpty(attribute(info, 'DateTime'));
    for (const identifier of asArray((info as XmlNode).QueueIdentifier)) {
      // `Number` trae las numéricas y las alfabéticas ("400", "S"); `Name`, las con nombre (ADR-028).
      const number = attribute(identifier, 'Number');
      const name = nonEmpty(attribute(identifier, 'Name'));
      const queue: QueueRef | undefined = number === undefined && name !== undefined ? { name } : toQueueRef(number);
      if (queue === undefined) throw malformed(`QueueIdentifier with Number="${number ?? ''}"`, response);
      queues.push({ queue, ...counters(identifier, `queue ${number ?? name}`, response) });
    }
  }
  const totalsNode = asArray(response.payload.Totals)[0];
  const totals = totalsNode === undefined ? undefined : counters(totalsNode, 'Totals', response);

  return {
    queues,
    ...(totals === undefined ? {} : { totals }),
    ...(analyzedAt === undefined ? {} : { analyzedAt }),
    warnings: response.warnings,
    ...respondedAtField(response.raw),
  };
}

function counters(node: unknown, label: string, response: SoapResponse): QueueActivityCounters {
  const result = {} as QueueActivityCounters;
  for (const [element, key] of COUNTERS) {
    const raw = attribute((node as XmlNode)[element], 'Count');
    const count = parseHostCount(raw);
    if (count === undefined) throw malformed(`${label} with ${element} Count="${raw ?? ''}"`, response);
    result[key] = count;
  }
  return result;
}

function malformed(detail: string, response: SoapResponse): SabreGatewayError {
  return new SabreGatewayError(`${QUEUE_ACTIVITY_SERVICE}: unrecognized response (${detail})`, {
    protocol: 'soap',
    status: response.status,
    retryable: false,
    raw: response.raw,
  });
}

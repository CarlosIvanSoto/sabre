// Access Queue (`QueueAccessLLSRQ` 2.1.1): entrar a una cola y navegarla. Ver
// ADR-018 (puntos 2, 3 y 4) y
// wiki/sources/access-queue-v2-1-1-design.md.
import { XMLParser } from 'fast-xml-parser';
import type { RequestOptions } from '../air/bargain-finder-max.js';
import { SabreBusinessError, SabreGatewayError, type SabreWarning } from '../errors/index.js';
import { asArray, respondedAtField, type SoapResponse, textOf } from '../http/soap-transport.js';
import { xmlEscape } from '../http/xml-escape.js';
import type { SessionRequest } from '../session/session.js';
import { type QueueRef, queueRefAttribute } from './queue-ref.js';

export const QUEUE_ACCESS_SERVICE = 'queueAccess';
const NAMESPACE = 'http://webservices.sabre.com/sabreXML/2011/10';

/** Texto exacto del fin de cola. Es la respuesta normal cuando no queda ningún PNR. */
export const END_OF_DISPLAY = 'END OF DISPLAY FOR REQUESTED DATA';
/**
 * Una cola vacía, como `stl:Error` de `access` y `list` (producción, #96). Las fuentes solo
 * mostraban `END OF DISPLAY`.
 */
export const QUEUE_EMPTY = 'QUEUE SELECTED WAS EMPTY';
/** `QXI` con la sesión fuera de una cola, como `stl:Error` (producción, #96). */
export const OFF_QUEUE = 'CANNOT DO THIS IF OFF QUEUE';

/** Why the queue ended: the usual end of the queue, or a queue that was empty on entry. */
export type QueueEndReason = 'end-of-display' | 'empty';

/** Máximo de filtros de `selection` y de colas de `remove({ from })`, según el design 2.1.1. */
export const MAX_SELECTIONS = 8;
export const MAX_REMOVE_FROM = 3;

/**
 * A filter for entering a queue: a host qualifier, e.g. `{ function: 'AL', criteria: 'DL' }` (only
 * the PNRs of that airline). Sabre validates the rules for combining them.
 */
export interface QueueSelection {
  function: string;
  criteria: string;
}

export interface QueueAccessRequest {
  queue: QueueRef;
  /** PCC of the queue. Default: the session's. */
  pcc?: string;
  /** Up to 8 filters. With a selection, the queue opens only the PNRs that meet the criteria. */
  selection?: readonly QueueSelection[];
}

/** A queue that `remove` takes the current PNR off. */
export interface QueueRemoveTarget {
  queue: QueueRef;
  /** Default: the session's PCC. */
  pcc?: string;
}

export interface QueueRemoveRequest {
  /** 1 to 3 queues to take the current PNR off at once. Without `from`, it comes off the current queue. */
  from?: readonly QueueRemoveTarget[];
}

export type QueueAccessOptions = RequestOptions;
export type QueueNavigationOptions = RequestOptions;

/** The PNR that the queue stopped at. */
export interface QueueItem {
  /** Locator: `Line/UniqueID@ID`. */
  locator: string;
  /**
   * `Line/DateTime`, exactly as it arrived: with a year in real responses (`"2024-05-15T13:24"`),
   * without a year in the design (`"12-21T07:00"`). Which date it is depends on the operation:
   *
   * - in `access`, `ignore` and `remove`, the **creation of the PNR** (measured in production, no
   *   official source);
   * - in `list`, the **placement on the queue** (production, #155).
   *
   * `place` inside a queue does not have it. It is returned as is.
   */
  placedAt?: string;
  /** `Line/POS/Source`: who placed the PNR. `agentSine` can be `SABRE`. */
  placedBy?: { agentSine?: string; pseudoCityCode?: string };
  /** `Line/PassengerName`. Real responses to entering a queue do not have it. */
  primaryPassenger?: string;
  /** `Line/Group`. Real responses to entering a queue do not have it. */
  group?: string;
  /**
   * `Paragraph/Text`: the PNR in host format, line by line and as is, with its indentation. Empty
   * lines arrive as `""`. Interpret it with `parseQueueParagraph`.
   */
  paragraph: readonly string[];
}

/**
 * A message of queue `S`, the PCC's message queue (ADR-028). It is not a PNR: it has no locator or
 * placement data, only free text.
 */
export interface QueueMessage {
  /** `Paragraph/Text`, line by line and as is, with its indentation. */
  text: string[];
}

/**
 * Result of an operation that moves forward in the queue. What is left on screen is told apart by
 * `kind`: a PNR (`'pnr'`, in numeric and named queues) or a message (`'message'`, in queue `S`).
 * The end of the queue is a result, not an error: `END OF DISPLAY FOR REQUESTED DATA` comes as
 * `{ done: true }`, also when entering an empty queue, and leaves the session outside the queue.
 */
export type QueueStep =
  | { done: false; kind: 'pnr'; item: QueueItem; warnings: SabreWarning[]; respondedAt?: string }
  | { done: false; kind: 'message'; message: QueueMessage; warnings: SabreWarning[]; respondedAt?: string }
  | { done: true; reason: QueueEndReason; message: string; warnings: SabreWarning[]; respondedAt?: string };

/** Qué acción de navegación se manda en `Navigation@Action`. */
type NavigationAction = 'I' | 'QR' | 'QXI';

const OPERATIONS: Record<NavigationAction, string> = { I: 'queue.ignore', QR: 'queue.remove', QXI: 'queue.exit' };

function root(body: string): string {
  return `<QueueAccessRQ Version="2.1.1" xmlns="${NAMESPACE}">${body}</QueueAccessRQ>`;
}

function identifier(queue: QueueRef, pcc: string): string {
  return `<QueueIdentifier ${queueRefAttribute(queue)} PseudoCityCode="${xmlEscape(pcc)}"/>`;
}

/** Los `Selection`, hermanos de `QueueIdentifier`. Los usan `access` y `list`. */
export function selectionXml(selection: readonly QueueSelection[]): string {
  return selection.map((filter) => `<Selection Function="${xmlEscape(filter.function)}" Criteria="${xmlEscape(filter.criteria)}"/>`).join('');
}

/** `Q/<PCC><cola>`, con los filtros de `Selection` si los hay. */
export function queueAccessPayload(queue: QueueRef, pcc: string, selection: readonly QueueSelection[] = []): string {
  return root(`${identifier(queue, pcc)}${selectionXml(selection)}`);
}

/** `Navigation@Action`. Solo `QR` lleva `QueueIdentifier`: las colas de las que sacar el PNR. */
export function queueNavigationPayload(action: NavigationAction, from: ReadonlyArray<{ queue: QueueRef; pcc: string }> = []): string {
  return root(`<Navigation Action="${action}"/>${from.map((target) => identifier(target.queue, target.pcc)).join('')}`);
}

/**
 * Las operaciones de Access Queue mueven el cursor: no se reintentan ante un fallo de red. El
 * transporte solo las repite ante `USG_*_BUSY` y `PREVIOUS ENTRY ACTIVE`.
 */
export function queueAccessRequest(payload: string, operation: string, options: RequestOptions): SessionRequest {
  return { service: QUEUE_ACCESS_SERVICE, action: 'QueueAccessLLSRQ', payload, idempotent: false, operation, ...options };
}

export function navigationOperation(action: NavigationAction): string {
  return OPERATIONS[action];
}

/**
 * Parser aparte para el `Paragraph`: el del transporte recorta los espacios, y el formato de host
 * usa la sangría. Se vuelve a leer el sobre (ya redactado) sin recortar.
 */
const paragraphParser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: false,
  processEntities: true,
  isArray: (name) => name === 'Text',
});

export type XmlNode = Record<string, unknown>;

export function node(value: unknown): XmlNode | undefined {
  if (Array.isArray(value)) return node(value[0]);
  return typeof value === 'object' && value !== null ? (value as XmlNode) : undefined;
}

export function attribute(value: unknown, name: string): string | undefined {
  const text = node(value)?.[`@${name}`];
  return typeof text === 'string' && text.trim() !== '' ? text.trim() : undefined;
}

function element(value: unknown): string | undefined {
  const text = textOf(Array.isArray(value) ? value[0] : value)?.trim();
  return text === undefined || text === '' ? undefined : text;
}

/**
 * Las líneas `Text` de una respuesta, tal cual: las de `Paragraph` en `QueueAccessRS` y las del
 * primer nivel en `QueuePlaceRS`.
 */
export function textLines(raw: string, payloadName: 'QueueAccessRS' | 'QueuePlaceRS'): string[] {
  let parsed: unknown;
  try {
    parsed = paragraphParser.parse(raw);
  } catch {
    return [];
  }
  const payload = node(node(node(node(parsed)?.Envelope)?.Body)?.[payloadName]);
  const container = payloadName === 'QueueAccessRS' ? node(payload?.Paragraph) : payload;
  return asArray(container?.Text).map((line) => (typeof line === 'string' ? line : (textOf(line) ?? '')));
}

/** Las líneas de `Paragraph/Text` de un `QueueAccessRS`, tal cual. */
export function paragraphLines(raw: string): string[] {
  return textLines(raw, 'QueueAccessRS');
}

/** Si un texto de Sabre es el fin de cola, comparado por el texto exacto. */
export function isEndOfDisplay(text: string | undefined): boolean {
  return text?.trim() === END_OF_DISPLAY;
}

/**
 * Si un `stl:Warning` o `stl:Error` es el fin de cola. El transporte junta los `Message` con
 * `" / "` y agrega el `ShortText` entre paréntesis, así que se busca el texto como una de esas
 * partes, entero.
 */
export function isEndOfDisplayResult(error: { message: string; service: string }): boolean {
  return resultHasText(error, END_OF_DISPLAY);
}

/** Si un `stl:Warning` o `stl:Error` trae `text` como una de sus partes, entero. */
export function resultHasText(error: { message: string; service: string }, text: string): boolean {
  const prefix = `${error.service}: `;
  const description = error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message;
  return description.split(/ \/ | \(|\)/).some((part) => part.trim() === text);
}

/**
 * El fin de cola, si llegó como `stl:Error` de `service`: `END OF DISPLAY` o una cola vacía
 * (`QUEUE SELECTED WAS EMPTY`). Si no, `undefined`.
 */
export function queueEndError(error: unknown, service: string): { reason: QueueEndReason; error: SabreBusinessError } | undefined {
  if (!(error instanceof SabreBusinessError) || error.service !== service) return undefined;
  const results = [error, ...error.errors];
  if (results.some((result) => resultHasText(result, QUEUE_EMPTY))) return { reason: 'empty', error };
  if (results.some(isEndOfDisplayResult)) return { reason: 'end-of-display', error };
  return undefined;
}

/** Si el error es el de `QXI` con la sesión fuera de una cola. */
export function isOffQueueError(error: unknown): error is SabreBusinessError {
  return error instanceof SabreBusinessError && [error, ...error.errors].some((result) => resultHasText(result, OFF_QUEUE));
}

/** El fin de cola. `raw` es el sobre del que sale `respondedAt`: la respuesta o el `stl:Error`. */
export function endStep(warnings: SabreWarning[], reason: QueueEndReason = 'end-of-display', raw?: unknown): QueueStep {
  return { done: true, reason, message: reason === 'empty' ? QUEUE_EMPTY : END_OF_DISPLAY, warnings, ...respondedAtField(raw) };
}

/**
 * Lee el paso de un `QueueAccessRS`. El fin de cola llega como primera línea del `Paragraph`
 * (evidencia de `1.0.8`, y la cola `S` en CERT) o como `stl:Warning`. Con `messages` (la sesión
 * está en la cola `S`), un `Paragraph` sin `Line` es un mensaje (CERT, 2026-11-06). Fuera de la
 * `S`, un `Line` sin localizador es una respuesta que el SDK no entiende: lanza
 * `SabreGatewayError`. En la `S`, un `Line` con localizador también lanza.
 */
export function parseQueueStep(response: SoapResponse, { messages = false }: { messages?: boolean } = {}): QueueStep {
  const { warnings } = response;
  const paragraph = paragraphLines(response.raw);
  const firstLine = paragraph.find((line) => line.trim() !== '');
  if (isEndOfDisplay(firstLine) || warnings.some(isEndOfDisplayResult)) return endStep(warnings, 'end-of-display', response.raw);

  if (messages && response.payload.Line === undefined && firstLine !== undefined) {
    return { done: false, kind: 'message', message: { text: paragraph }, warnings, ...respondedAtField(response.raw) };
  }
  const fields = messages ? undefined : lineFields(response.payload.Line);
  if (fields === undefined) {
    const expected = messages ? 'no message Paragraph or end of queue in queue S' : 'no Line/UniqueID or end of queue';
    throw new SabreGatewayError(`${QUEUE_ACCESS_SERVICE}: unrecognized response (${expected})`, {
      protocol: 'soap',
      status: response.status,
      retryable: false,
      raw: response.raw,
    });
  }
  const item: QueueItem = { ...fields, paragraph };
  return { done: false, kind: 'pnr', item, warnings, ...respondedAtField(response.raw) };
}

/** Los campos de un `Line`, o `undefined` si no trae `UniqueID`. */
export function lineFields(value: unknown): Omit<QueueItem, 'paragraph'> | undefined {
  const line = node(value);
  const locator = attribute(line?.UniqueID, 'ID');
  if (line === undefined || locator === undefined) return undefined;
  const source = node(node(line.POS)?.Source);
  const agentSine = attribute(source, 'AgentSine');
  const pseudoCityCode = attribute(source, 'PseudoCityCode');
  const placedAt = element(line.DateTime);
  const primaryPassenger = element(line.PassengerName);
  const group = element(line.Group);
  return {
    locator,
    ...(placedAt === undefined ? {} : { placedAt }),
    ...(agentSine === undefined && pseudoCityCode === undefined
      ? {}
      : {
          placedBy: {
            ...(agentSine === undefined ? {} : { agentSine }),
            ...(pseudoCityCode === undefined ? {} : { pseudoCityCode }),
          },
        }),
    ...(primaryPassenger === undefined ? {} : { primaryPassenger }),
    ...(group === undefined ? {} : { group }),
  };
}

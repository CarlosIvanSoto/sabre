// Lista de una cola (`QueueAccessLLSRQ` 2.1.1 con `List@Ind`): sus localizadores, sin recorrerla.
// Ver ADR-018 (punto 2) y
// wiki/sources/access-queue-v2-1-1-design.md.
import type { RequestOptions } from '../air/bargain-finder-max.js';
import { SabreGatewayError, type SabreWarning } from '../errors/index.js';
import { asArray, respondedAtField, type SoapResponse } from '../http/soap-transport.js';
import { xmlEscape } from '../http/xml-escape.js';
import type { SessionRequest } from '../session/session.js';
import {
  attribute,
  isEndOfDisplay,
  isEndOfDisplayResult,
  lineFields,
  paragraphLines,
  QUEUE_ACCESS_SERVICE,
  type QueueItem,
  type QueueSelection,
  selectionXml,
} from './queue-access.js';
import { type QueueRef, queueRefAttribute } from './queue-ref.js';

const NAMESPACE = 'http://webservices.sabre.com/sabreXML/2011/10';

export interface QueueListRequest {
  queue: QueueRef;
  /** PCC of the queue. Default: the session's. */
  pcc?: string;
  /** `true` to also request the primary passenger of each PNR (`Q/…/LN`). */
  primaryPassenger?: boolean;
  /**
   * Up to 8 filters, as in `access`, but in the list Sabre only accepts `QD` (date of placement on
   * the queue, e.g. `{ function: 'QD', criteria: '05NOV' }`) or `AK` (the agent who placed it, PCC
   * plus sine, e.g. `{ function: 'AK', criteria: 'PCC1AAT' }`): with any other code it answers
   * `VALID SELECTION CODE FOR QUEUE LIST ARE QD OR AK` (production, #155). The SDK rejects it
   * without reaching the network.
   */
  selection?: readonly QueueSelection[];
}

/**
 * Los únicos códigos de `Selection` que Sabre acepta en la lista (producción, #155): `QD`, la fecha
 * de colocación en la cola, y `AK`, el agente que colocó el PNR (`AK-<PCC><firma>`, según
 * wiki/sources/funciones-de-seleccion-de-colas.md). `QD` se probó en `list`; `AK` no.
 */
export const LIST_SELECTION_FUNCTIONS: readonly string[] = ['QD', 'AK'];

export type QueueListOptions = RequestOptions;

/**
 * A PNR of the list: the fields of its `Line`. Its `placedAt` is the **placement on the queue**,
 * the date that `QD` filters by (production, #155). It is not the same date as the `placedAt` of
 * `access`, which is the **creation of the PNR**.
 */
export interface QueueListEntry extends Omit<QueueItem, 'paragraph'> {
  /** `Line@Number`: the position in the list. */
  position?: number;
}

export interface QueueListResponse {
  /** The locators, in queue order. */
  locators: string[];
  /** One item per PNR, in the same order as `locators`. */
  entries: QueueListEntry[];
  /** `Paragraph/Text` as is: it starts with the header `QUEUE LIST FOR <PCC>  QUEUE <n>`. */
  paragraph: string[];
  warnings: SabreWarning[];
  /**
   * `eb:Timestamp` of Sabre's response, in ISO 8601 UTC (`"2026-11-06T17:34:16Z"`). Unlike the host
   * dates, it has a year and a zone. Missing if Sabre does not send it.
   */
  respondedAt?: string;
}

/** `Q/<PCC><cola>/L`. Los `Selection` van después de `QueueIdentifier`, como en `access`. */
export function queueListPayload(queue: QueueRef, pcc: string, primaryPassenger: boolean, selection: readonly QueueSelection[] = []): string {
  const list = primaryPassenger ? '<List Ind="true" PrimaryPassenger="true"/>' : '<List Ind="true"/>';
  return `<QueueAccessRQ Version="2.1.1" xmlns="${NAMESPACE}"><QueueIdentifier ${queueRefAttribute(queue)} PseudoCityCode="${xmlEscape(pcc)}">${list}</QueueIdentifier>${selectionXml(selection)}</QueueAccessRQ>`;
}

/** `list` es una lectura (decisión de la revisión): se reintenta como `count`. */
export function queueListRequest(payload: string, options: QueueListOptions): SessionRequest {
  return {
    service: QUEUE_ACCESS_SERVICE,
    action: 'QueueAccessLLSRQ',
    payload,
    idempotent: true,
    operation: 'queue.list',
    ...options,
  };
}

export function emptyList(warnings: SabreWarning[], paragraph: string[] = [], raw?: unknown): QueueListResponse {
  return { locators: [], entries: [], paragraph, warnings, ...respondedAtField(raw) };
}

/**
 * Lee la lista. No pagina: Sabre devuelve la cola entera en una sola respuesta (1221 `Line` en
 * ~279 KB, producción, #155). Una cola vacía (fin de cola como primera línea o como `stl:Warning`) da una lista
 * vacía. Un `Line` sin `UniqueID` es una respuesta que el SDK no entiende: lanza
 * `SabreGatewayError`.
 */
export function parseQueueList(response: SoapResponse): QueueListResponse {
  const { warnings } = response;
  const paragraph = paragraphLines(response.raw);
  const firstLine = paragraph.find((line) => line.trim() !== '');
  if (isEndOfDisplay(firstLine) || warnings.some(isEndOfDisplayResult)) return emptyList(warnings, paragraph, response.raw);

  const entries = asArray(response.payload.Line).map((line): QueueListEntry => {
    const fields = lineFields(line);
    if (fields === undefined) {
      throw new SabreGatewayError(`${QUEUE_ACCESS_SERVICE}: unrecognized response (Line without UniqueID in the list)`, {
        protocol: 'soap',
        status: response.status,
        retryable: false,
        raw: response.raw,
      });
    }
    const number = attribute(line, 'Number');
    const position = number !== undefined && /^\d+$/.test(number) ? Number(number) : undefined;
    return { ...(position === undefined ? {} : { position }), ...fields };
  });
  return { locators: entries.map((entry) => entry.locator), entries, paragraph, warnings, ...respondedAtField(response.raw) };
}

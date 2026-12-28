// Referencia a una cola de PNR, la misma en la entrada y en la salida. Ver
// ADR-018 (punto 2 y decisiones de la revisión) y
// wiki/sources/ingresar-a-una-cola.md.
import { xmlEscape } from '../http/xml-escape.js';

/**
 * A queue (ADR-028). There are three kinds, and they travel in two different attributes of
 * `QueueIdentifier`:
 * - **numeric**, 0 to 511: `400` → `Number="400"`;
 * - **alphabetic**, one or two uppercase letters: `'S'` → `Number="S"`. `S` is the PCC's
 *   **message** queue (it counts the same as `Totals Type="MESSAGES"`): it has no PNRs and cannot
 *   be listed;
 * - **named** (QN and QNB tables): `{ name: 'HOTELS' }` → `Name="HOTELS"`.
 *
 * What `queue.count` returns is passed as is to the other operations. Queues 0–49 are system
 * queues: the SDK does not restrict them.
 */
export type QueueRef = number | string | { name: string };

/** Primera y última cola numérica de un PCC. */
export const MIN_QUEUE_NUMBER = 0;
export const MAX_QUEUE_NUMBER = 511;

/** The PCC's message queue: it has no PNRs and Sabre does not list it (`INVALID ENTRY`). */
export const MESSAGE_QUEUE = 'S';

/**
 * Una cola alfabética: una o dos letras mayúsculas. Es una regla laxa a propósito: la documentación
 * solo muestra `S` y `A`, y no se sabe si hay colas de dos letras (ADR-028).
 */
const ALPHA_QUEUE = /^[A-Z]{1,2}$/;

function fail(message: string): never {
  throw new TypeError(`sabre-client: ${message}`);
}

/** Valida una `QueueRef` de la entrada, sin red. `label` es el nombre del campo en el mensaje. */
export function validateQueueRef(value: unknown, label: string): asserts value is QueueRef {
  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= MIN_QUEUE_NUMBER && value <= MAX_QUEUE_NUMBER) return;
    fail(`${label} must be an integer queue number from ${MIN_QUEUE_NUMBER} to ${MAX_QUEUE_NUMBER}, an alphabetic queue ('S') or { name }`);
  }
  if (typeof value === 'string') {
    if (ALPHA_QUEUE.test(value)) return;
    // Cada cola tiene una sola forma: '12' no se convierte en 12, ni 's' en 'S' (ADR-028).
    if (/^\d+$/.test(value.trim())) fail(`${label}: a numeric queue goes as a number (${Number(value)}), not as a string`);
    fail(`${label} must be an alphabetic queue of one or two uppercase letters (e.g. 'S')`);
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const { name } = value as { name?: unknown };
    if (typeof name !== 'string' || name.trim() === '') fail(`${label}.name must be a non-empty string`);
    // Un { name } de una o dos letras es casi seguro una cola alfabética mal armada, p. ej. el
    // { name: 'S' } que devolvía count en la 0.4.x: Sabre lo rechaza con INVALID QUEUE NAME FORMAT.
    // Ninguna fuente confirma que no existan colas con nombre tan cortas: si aparece una, se afloja
    // esta regla, y eso no rompe la compatibilidad (ADR-028, sub-decisión ii).
    if (ALPHA_QUEUE.test(name)) fail(`${label}: '${name}' is an alphabetic queue: pass '${name}', not { name: '${name}' }`);
    return;
  }
  fail(`${label} must be a queue number (0–511), an alphabetic queue ('S') or { name }`);
}

/** Atributo de `QueueIdentifier`: `Number="12"`, `Number="S"` o `Name="HOTELS"`, ya escapado. */
export function queueRefAttribute(queue: QueueRef): string {
  if (typeof queue === 'number') return `Number="${queue}"`;
  if (typeof queue === 'string') return `Number="${xmlEscape(queue)}"`;
  return `Name="${xmlEscape(queue.name)}"`;
}

/**
 * A range of numeric queues, from `start` to `end`, both included: `{ start: 1, end: 25 }` is the
 * host's `QC/<PCC>1-25`. `count` and `activity` use it. Unlike requesting the whole PCC, Sabre
 * returns every queue in the range, including the empty ones, with count `0` (CERT and production,
 * #213).
 *
 * The design also accepts ranges of named queues (`TEST1-TEST2`), but no test has seen them: for
 * now, only numbers.
 */
export interface QueueRange {
  start: number;
  end: number;
}

/** Valida un `QueueRange` de la entrada, sin red. `label` es el nombre del campo en el mensaje. */
export function validateQueueRange(value: unknown, label: string): asserts value is QueueRange {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${label} must be { start, end }`);
  const { start, end } = value as { start?: unknown; end?: unknown };
  for (const [name, bound] of [
    ['start', start],
    ['end', end],
  ] as const) {
    if (typeof bound !== 'number' || !Number.isInteger(bound) || bound < MIN_QUEUE_NUMBER || bound > MAX_QUEUE_NUMBER) {
      fail(`${label}.${name} must be an integer queue number from ${MIN_QUEUE_NUMBER} to ${MAX_QUEUE_NUMBER}`);
    }
  }
  if ((start as number) >= (end as number)) fail(`${label}.start must be less than ${label}.end (for a single queue, use queue)`);
}

/**
 * `QueueIdentifier` de `QueueCountRQ` y `QueueAnalysisRQ`: todo el PCC, una cola o un rango. `Range`
 * va como hijo y sin `Number` ni `Name`: con los dos, Sabre responde `Client.Validation` (#213).
 */
export function queueIdentifierXml(pcc: string, target: { queue?: QueueRef; range?: QueueRange } = {}): string {
  const pccAttribute = `PseudoCityCode="${xmlEscape(pcc)}"`;
  if (target.range !== undefined) {
    return `<QueueIdentifier ${pccAttribute}><Range Start="${target.range.start}" End="${target.range.end}"/></QueueIdentifier>`;
  }
  if (target.queue !== undefined) return `<QueueIdentifier ${queueRefAttribute(target.queue)} ${pccAttribute}/>`;
  return `<QueueIdentifier ${pccAttribute}/>`;
}

/** Whether the queue is the message queue (`'S'`). */
export function isMessageQueue(queue: QueueRef): boolean {
  return queue === MESSAGE_QUEUE;
}

/**
 * Lee el `Number` de una respuesta (`QueueCountRS`, `QueuePlaceRS`, `QueueAnalysisRS`): `"12"` da
 * `12`, y `"S"`, `'S'`. Devuelve `undefined` si viene vacío. Un `Number` que no es ni numérico ni
 * alfabético sale tal cual, como string: es lo que mandó Sabre.
 */
export function toQueueRef(value: string | undefined): QueueRef | undefined {
  const text = value?.trim();
  if (text === undefined || text === '') return undefined;
  return /^\d+$/.test(text) ? Number(text) : text;
}

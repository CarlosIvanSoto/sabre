// Respuestas de producción grabadas en la validación del Tier 3 (#96 y #97), anonimizadas: PCC
// como `XXXX`, firmas como `AAA`, localizadores como alias (`AAAAAA`…), el token como
// `[REDACTED]` y el párrafo enmascarado (letras a `X`, dígitos a `9`), salvo los avisos PIC,
// los encabezados fijos y el fin de cola. Ver scripts/lib/legacy-recorder.mjs.
import placeJson from '../../test/fixtures/queue.production-place.json';
import placeWithoutCodeJson from '../../test/fixtures/queue.production-place-sin-pic.json';
import placeWithoutCodeInsideJson from '../../test/fixtures/queue.production-place-sin-pic-adentro.json';
import emptyQueueJson from '../../test/fixtures/queue.production-walk-empty-queue.json';
import walkJson from '../../test/fixtures/queue.production-walk.json';

/** A recorded response: the SDK operation, the HTTP status and the SOAP envelope exactly as it arrived. */
export interface RecordedResponse {
  /** `operation` of `onRawResponse` (`'openSession'`, `'queue.access'`…) or `probe.*` if the script sent it raw. */
  operation: string;
  status: number;
  body: string;
}

/** A recorded run: its responses in the order in which they arrived. */
export interface RecordedFixture {
  /** Date of the run, `YYYY-MM-DD` in UTC. */
  recordedAt: string;
  responses: readonly RecordedResponse[];
}

function fixture(json: { recordedAt: string; responses: readonly RecordedResponse[] }): RecordedFixture {
  return Object.freeze({
    recordedAt: json.recordedAt,
    responses: Object.freeze(json.responses.map(({ operation, status, body }) => Object.freeze({ operation, status, body }))),
  });
}

/**
 * The production runs of Tier 3. Each one uses its own locator aliases, so they can be put together
 * in a fake with `queueFakePnrs` without clashing:
 * - `walk`: `AAAAAA`–`AAAAAD`; `place`: `AAAAAE`–`AAAAAF`; `placeWithoutInstructionCodeInside`:
 *   `AAAAAG`–`AAAAAH`.
 *
 * What each one has:
 * - `walk`: `count`, `list`, `access` and `ignore` on a queue of 4 PNRs up to the end of the queue,
 *   plus `I` and `QXI` outside a queue;
 * - `emptyQueue`: `access` and `list` on an empty queue (`QUEUE SELECTED WAS EMPTY`);
 * - `place`: `place` outside and inside a queue, and `remove` up to the end of the queue;
 * - `placeWithoutInstructionCode` and `placeWithoutInstructionCodeInside`: `place` without a PIC,
 *   outside (`INSTRUCTION NUMBER NOT IN RANGE`) and inside a queue (`NEED INSTRUCTION NUMBER`).
 *
 * The `list` of `walk` was recorded without `primaryPassenger: true` (without `/LN`), so no `Line`
 * has `PassengerName` (#193).
 */
export const queueFixtures: Readonly<{
  walk: RecordedFixture;
  emptyQueue: RecordedFixture;
  place: RecordedFixture;
  placeWithoutInstructionCode: RecordedFixture;
  placeWithoutInstructionCodeInside: RecordedFixture;
}> = Object.freeze({
  walk: fixture(walkJson),
  emptyQueue: fixture(emptyQueueJson),
  place: fixture(placeJson),
  placeWithoutInstructionCode: fixture(placeWithoutCodeJson),
  placeWithoutInstructionCodeInside: fixture(placeWithoutCodeInsideJson),
});

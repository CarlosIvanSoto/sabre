// De una corrida grabada a los PNR del fake de colas (#166, ADR-027 D2): lee las respuestas con el
// parseo del SDK, así el consumidor no tiene que leer el XML por su cuenta.
import { asArray, untrimmedPayload } from '../http/soap-transport.js';
import { attribute, isEndOfDisplay, lineFields, textLines } from '../queue/queue-access.js';
import { signatureLocator } from '../queue/queue-place.js';
import type { RecordedFixture } from './fixtures.js';
import type { QueueFakePnr } from './queue-fake.js';

/** Las operaciones cuyas respuestas traen PNR de una cola. */
const QUEUE_OPERATION = /^queue\.(list|access|ignore|remove|place)$/;

/**
 * The PNRs of a recorded run, ready for `createQueueFake`: first those of `queue.list`, in its
 * order, and then those that appear in the other queue responses (`access`, `ignore`, `remove`,
 * `place`), in the order in which they appear. Each locator is returned only once.
 *
 * - `placedAt`, `placedBy` and `primaryPassenger` come from the `Line` of `list`. If the PNR is not
 *   in the list, they come from the `Line` of the first `access`, `ignore` or `remove` that has it
 *   (there `placedAt` is the creation of the PNR, not its placement on the queue).
 * - `primaryPassenger` is only returned if the `Line` has `PassengerName`, and Sabre only sends it
 *   in a `list` with `primaryPassenger: true` (`/LN`). The fixtures of `queueFixtures` were
 *   recorded without `/LN`, so their PNRs have no passenger. If the consumer needs one, add it with
 *   a `map`; the helper does not make up data that the recording does not have (#193).
 * - `paragraph` is that of the first `access`, `ignore`, `remove` or `place` that shows the PNR, as
 *   is. The locator of the paragraph comes from the `Line`, or from the signature line if there is
 *   no `Line` (`place` inside a queue).
 * - A PNR that only appears as placed (`place` outside a queue) has no paragraph, and the fake adds
 *   a signature line to it.
 *
 * Whoever uses it decides which queue they go on:
 *
 * ```ts
 * createQueueFake({ queues: { '9': queueFakePnrs(queueFixtures.walk) } })
 * ```
 *
 * The fixtures of `queueFixtures` use different aliases (`walk`: `AAAAAA`–`AAAAAD`, `place`:
 * `AAAAAE`–`AAAAAF`, `placeWithoutInstructionCodeInside`: `AAAAAG`–`AAAAAH`), so the PNRs of
 * several of them can be put together in the same fake.
 */
export function queueFakePnrs(fixture: RecordedFixture): QueueFakePnr[] {
  const pnrs = new Map<string, QueueFakePnr>();
  const add = (locator: string, fields: Omit<QueueFakePnr, 'locator'>) => {
    const current = pnrs.get(locator) ?? { locator };
    // Lo primero que se vio de cada campo se queda: la lista va antes que el resto.
    pnrs.set(locator, { ...fields, ...current });
  };

  const responses = fixture.responses.filter((response) => QUEUE_OPERATION.test(response.operation));
  const ordered = [
    ...responses.filter((response) => response.operation === 'queue.list'),
    ...responses.filter((response) => response.operation !== 'queue.list'),
  ];
  for (const response of ordered) {
    const payload = untrimmedPayload(response.body);
    const lines = asArray(payload?.Line)
      .map(lineFields)
      .filter((fields) => fields !== undefined);
    for (const { locator, placedAt, placedBy, primaryPassenger } of lines) {
      add(locator, {
        ...(placedAt === undefined ? {} : { placedAt }),
        ...(placedBy === undefined ? {} : { placedBy }),
        ...(primaryPassenger === undefined ? {} : { primaryPassenger }),
      });
    }
    if (response.operation === 'queue.list') continue;
    // `place` fuera de una cola: cada PNR colocado, en su `QueueInfo`.
    for (const info of asArray(payload?.QueueInfo)) {
      const locator = attribute((info as Record<string, unknown>).UniqueID, 'ID');
      if (locator !== undefined) add(locator, {});
    }

    const paragraph = textLines(response.body, /<(?:\w+:)?QueuePlaceRS\b/.test(response.body) ? 'QueuePlaceRS' : 'QueueAccessRS');
    if (paragraph.length === 0 || isEndOfDisplay(paragraph.find((line) => line.trim() !== ''))) continue;
    const locator = lines.length === 1 ? lines[0]!.locator : signatureLocator(paragraph);
    if (locator !== undefined) add(locator, { paragraph });
  }
  return [...pnrs.values()];
}

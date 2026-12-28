// Módulo de dominio `session.queue` (Queue Management). Las operaciones viven en la sesión porque
// necesitan su estado. Ver ADR-018 (punto 2 y
// decisiones de la revisión).
import { SabreBusinessError, SabreGatewayError, SabreSessionError } from '../errors/index.js';
import type { EventLogger } from '../logging/logger.js';
import type { SoapResponse } from '../http/soap-transport.js';
import { isPseudoCityCode } from '../session/credentials.js';
import type { SessionRequest } from '../session/session.js';
import {
  isOffQueueError,
  queueEndError,
  endStep,
  MAX_REMOVE_FROM,
  MAX_SELECTIONS,
  navigationOperation,
  type QueueAccessOptions,
  type QueueAccessRequest,
  queueAccessPayload,
  queueAccessRequest,
  type QueueNavigationOptions,
  queueNavigationPayload,
  type QueueRemoveRequest,
  type QueueEndReason,
  type QueueItem,
  type QueueSelection,
  type QueueStep,
  parseQueueStep,
} from './queue-access.js';
import { type QueueCountOptions, type QueueCountRequest, type QueueCountResponse, parseQueueCountResponse, queueCountRequest } from './queue-count.js';
import {
  emptyList,
  LIST_SELECTION_FUNCTIONS,
  parseQueueList,
  type QueueListOptions,
  type QueueListRequest,
  type QueueListResponse,
  queueListPayload,
  queueListRequest,
} from './queue-list.js';
import {
  parseQueueActivityResponse,
  type QueueActivityOptions,
  type QueueActivityRequest,
  type QueueActivityResponse,
  queueActivityRequest,
} from './queue-activity.js';
import { isInstructionCode } from './instruction-code.js';
import {
  type QueuePlaceTarget,
  MAX_PLACE_LOCATORS,
  MAX_PLACE_TO,
  parsePlaceResult,
  parsePlaceStep,
  parsePlaceUnknown,
  type QueuePlaceOptions,
  type QueuePlaceRequest,
  type QueuePlaceResponse,
  type QueuePlaceResult,
  queuePlacePayload,
  queuePlaceRequest,
  type ResolvedPlaceTarget,
} from './queue-place.js';
import { isMessageQueue, type QueueRange, type QueueRef, validateQueueRange, validateQueueRef } from './queue-ref.js';

/**
 * Where the session is with respect to the queues: `'outside'`, `'inside'` (on an item of a queue: a
 * PNR, which is in the AAA, or a message in queue `S`) or `'unknown'` (an operation failed inside a
 * queue, or an `access` failed without a response from Sabre, and it is unknown whether Sabre left the
 * session inside). Leave `'unknown'` with `exit()`.
 */
export type QueueState = 'outside' | 'inside' | 'unknown';

/** What to do with a PNR in `queue.process`. */
export type QueueProcessAction = { action: 'remove' } | { action: 'ignore' } | { action: 'place'; to: readonly QueuePlaceTarget[] };

export interface QueueProcessRequest extends QueueAccessRequest {
  /** Maximum number of PNRs to visit. On reaching it, it exits with `QXI`. No limit by default. */
  limit?: number;
}

export interface QueueProcessResult {
  /** How many PNRs were passed to the callback. */
  visited: number;
  /** Why it ended: the end of the queue, a queue that was empty on entry, or `limit`. */
  ended: QueueEndReason | 'limit';
}

/** @internal Lo que la sesión le presta al módulo de colas. */
export interface QueueContext {
  /** Una llamada a Sabre dentro de la sesión, con uso exclusivo. */
  send(request: SessionRequest): Promise<SoapResponse>;
  /** PCC de la sesión: el default de cada operación. */
  pcc: string;
  log: EventLogger;
}

function fail(message: string): never {
  throw new TypeError(`sabre-client: ${message}`);
}

/**
 * Si el error es una respuesta clara de Sabre que rechazó el request: un `stl:Error` o un SOAP
 * fault con código. Un fallo de red, una cancelación o una respuesta que el SDK no entiende no lo
 * son: el request pudo haberse procesado.
 */
function rejectedBySabre(error: unknown): boolean {
  return error instanceof SabreBusinessError || (error instanceof SabreGatewayError && error.code !== undefined);
}

export class QueueManagement {
  readonly #context: QueueContext;
  #state: QueueState = 'outside';
  /** Si la última cola a la que se entró es la `S`: ahí cada paso es un mensaje, no un PNR. */
  #messages = false;

  /** @internal Lo construye `SabreSession`. */
  constructor(context: QueueContext) {
    this.#context = context;
  }

  /**
   * Whether the session is inside a queue. The SDK keeps track of it: `access` with a PNR, or
   * with a message in queue `S`, sets it to `'inside'`, and the end of the queue or `exit()`, to
   * `'outside'`.
   */
  get state(): QueueState {
    return this.#state;
  }

  /**
   * Get Queue Count (`QueueCountLLSRQ` 2.2.1): how many messages or PNRs there are on each queue of
   * the PCC, plus the totals. Each `queue` in the response can be passed as is to the other queue
   * operations.
   *
   * Without filters it counts the whole PCC. With `queue`, only that queue; with `range`, every
   * queue in the range, including the empty ones. With `selection` (which needs `queue`), only the
   * PNRs that meet it: with the same `QD`, it gives the same as `list` (CERT and production, #213).
   *
   * It can be called inside or outside a queue, and it does not change `state`. It is a read: it is
   * retried on transient failures. These throw `TypeError` without reaching the network: a PCC that
   * does not have 3 or 4 alphanumeric characters, an invalid `queue` or `range`, `queue` and
   * `range` together, an invalid `selection` (as in `access`) or a `selection` without `queue`.
   */
  async count(request: QueueCountRequest = {}, options: QueueCountOptions = {}): Promise<QueueCountResponse> {
    if (typeof request !== 'object' || request === null) fail('queue.count takes { pcc?, queue?, range?, selection? }');
    const pcc = this.#pcc(request.pcc, 'pcc');
    const { queue, range } = validateQueueTarget(request, 'queue.count');
    const selection = validateSelection(request.selection);
    if (selection.length > 0 && queue === undefined) {
      fail(
        range === undefined
          ? 'selection in count needs queue: without a queue, Sabre answers QUEUE SELECTED NOT VALID OR CLOSED'
          : 'selection in count needs queue, not range: with a range, Sabre answers KEYS NOT ALLOWED',
      );
    }
    const target = { ...(queue === undefined ? {} : { queue }), ...(range === undefined ? {} : { range }), ...(selection.length === 0 ? {} : { selection }) };
    const response = await this.#context.send(queueCountRequest(pcc, options, target));
    return parseQueueCountResponse(response);
  }

  /**
   * Get Queue Activity (`QueueAnalysisLLSRQ` 2.0.0, the host's `QA`): for each queue of the PCC,
   * the eight activity counters (`numMessages`, `ended`, `ignored`, `moved`, `removed`,
   * `transferred`, `leftMessageToContact` and `unableToReach`), plus the totals. Each `queue` can
   * be passed as is to the other queue operations. No source says since when they count: the SDK
   * returns them without interpreting them.
   *
   * It can be called inside or outside a queue, and it does not change `state`. It is a read: it is
   * retried on transient failures. It does not require duty code 9 (CERT and production).
   *
   * Without filters it analyzes the whole PCC. With `queue`, only that queue; with `range`, every
   * queue in the range, including those with all their counters at 0. These throw `TypeError`
   * without reaching the network: a PCC that does not have 3 or 4 alphanumeric characters, an
   * invalid `queue` or `range`, and `queue` and `range` together.
   */
  async activity(request: QueueActivityRequest = {}, options: QueueActivityOptions = {}): Promise<QueueActivityResponse> {
    if (typeof request !== 'object' || request === null) fail('queue.activity takes { pcc?, queue?, range? }');
    const pcc = this.#pcc(request.pcc, 'pcc');
    const target = validateQueueTarget(request, 'queue.activity');
    const response = await this.#context.send(queueActivityRequest(pcc, options, target));
    return parseQueueActivityResponse(response);
  }

  /**
   * The list of locators of a queue (`QueueAccessLLSRQ` with `List`), without working through it.
   * With `primaryPassenger: true`, each entry also has the primary passenger. An empty queue gives
   * an empty list.
   *
   * It does not paginate: Sabre returns the whole queue in one response, even with more than 1000
   * PNRs. With `selection`, only the PNRs that meet the filter; Sabre accepts only `QD` or `AK` in
   * the list.
   *
   * It does not change `state`. It is a read: it is retried on transient failures. It throws
   * `TypeError` without reaching the network if `queue` or `pcc` are not valid, if
   * `primaryPassenger` is not a boolean, or if `selection` is not valid or has a code other than
   * `QD` or `AK`.
   */
  async list(request: QueueListRequest, options: QueueListOptions = {}): Promise<QueueListResponse> {
    if (typeof request !== 'object' || request === null) fail('queue.list takes { queue, pcc?, primaryPassenger?, selection? }');
    validateQueueRef(request.queue, 'queue');
    // Sabre no lista la cola de mensajes de ninguna forma: INVALID ENTRY con Number="S" (ADR-028).
    if (isMessageQueue(request.queue)) fail("queue 'S' is the PCC's message queue: it has no PNRs and Sabre does not list it");
    const pcc = this.#pcc(request.pcc, 'pcc');
    const { primaryPassenger = false } = request;
    if (typeof primaryPassenger !== 'boolean') fail('primaryPassenger must be a boolean');
    const selection = validateSelection(request.selection);
    selection.forEach((filter, index) => {
      // Sabre: VALID SELECTION CODE FOR QUEUE LIST ARE QD OR AK (producción, #155).
      if (!LIST_SELECTION_FUNCTIONS.includes(filter.function)) {
        fail(`selection[${index}].function in list can only be ${LIST_SELECTION_FUNCTIONS.join(' or ')}: Sabre does not accept any other code in the list`);
      }
    });
    const send = queueListRequest(queueListPayload(request.queue, pcc, primaryPassenger, selection), options);
    try {
      return parseQueueList(await this.#context.send(send));
    } catch (error) {
      const end = queueEndError(error, send.service);
      if (end !== undefined) return emptyList([...end.error.warnings], [], end.error.raw);
      throw error;
    }
  }

  /**
   * Access Queue (`QueueAccessLLSRQ` 2.1.1): enters a queue and returns its first PNR
   * (`kind: 'pnr'`). In queue `S`, the message queue, it returns the first message
   * (`kind: 'message'`), and `ignore` moves to the next one without deleting it (CERT, 2026-11-06).
   * A queue that is empty, or has no PNRs that meet `selection`, returns `{ done: true }` and the
   * session stays outside.
   *
   * It throws `TypeError` without reaching the network if the session is already inside a queue (or
   * in `'unknown'`: call `exit()` first), if `queue` is not 0 to 511 or `{ name }`, or with more
   * than 8 filters. It moves the cursor: it is never retried on a network failure, and that failure
   * leaves `state` in `'unknown'`.
   */
  async access(request: QueueAccessRequest, options: QueueAccessOptions = {}): Promise<QueueStep> {
    if (this.#state === 'inside') fail('the session is already inside a queue: leave with queue.exit() before entering another one');
    if (this.#state === 'unknown') fail('it is unknown whether the session is still inside a queue: call queue.exit() before entering one');
    if (typeof request !== 'object' || request === null) fail('queue.access takes { queue, pcc?, selection? }');
    validateQueueRef(request.queue, 'queue');
    const pcc = this.#pcc(request.pcc, 'pcc');
    const selection = validateSelection(request.selection);
    this.#messages = isMessageQueue(request.queue);
    return this.#step(queueAccessRequest(queueAccessPayload(request.queue, pcc, selection), 'queue.access', options));
  }

  /**
   * Leaves the current PNR on the queue and moves to the next one (`I`). Outside a queue it throws
   * `TypeError` without reaching the network.
   */
  async ignore(options: QueueNavigationOptions = {}): Promise<QueueStep> {
    this.#requireQueue('ignore');
    return this.#step(queueAccessRequest(queueNavigationPayload('I'), navigationOperation('I'), options));
  }

  /**
   * Removes the current PNR from the queue and moves to the next one (`QR`). With `from` (1 to 3
   * queues), it removes it from those queues at once. Outside a queue it throws `TypeError` without
   * reaching the network. In queue `S` it sends `QR` all the same, but there is no evidence of what
   * Sabre does with the message.
   */
  async remove(request: QueueRemoveRequest = {}, options: QueueNavigationOptions = {}): Promise<QueueStep> {
    this.#requireQueue('remove');
    const from = this.#removeFrom(request.from);
    return this.#step(queueAccessRequest(queueNavigationPayload('QR', from), navigationOperation('QR'), options));
  }

  /**
   * Exits the queue without ending the transaction (`QXI`) and leaves `state` in `'outside'`.
   * Outside a queue it throws `TypeError` without reaching the network. In `'unknown'` it sends
   * `QXI` all the same and, if Sabre rejects it with `CANNOT DO THIS IF OFF QUEUE` (the session was
   * no longer in a queue), it takes that as success. Any other error throws and leaves `'unknown'`.
   */
  async exit(options: QueueNavigationOptions = {}): Promise<void> {
    this.#requireQueue('exit');
    const before = this.#state;
    const request = queueAccessRequest(queueNavigationPayload('QXI'), navigationOperation('QXI'), options);
    try {
      await this.#context.send(request);
    } catch (error) {
      if (before === 'unknown' && isOffQueueError(error)) {
        // Sabre dice que la sesión ya no estaba en una cola (`CANNOT DO THIS IF OFF QUEUE`,
        // producción, #96): la salida se da por buena. Cualquier otro error lanza.
        this.#context.log.emit('info', 'sabre.queue.exitTolerated', { code: error.code, error });
        this.#state = 'outside';
        return;
      }
      this.#onError(error);
      throw error;
    }
    this.#state = 'outside';
  }

  /**
   * Works through a queue: enters with `access`, calls `callback` with each PNR, runs the action it
   * returns (`remove`, `ignore` or `place`) and finishes at the end of the queue. It does nothing
   * that cannot be done with the primitives.
   *
   * - With `limit`, after visiting that many PNRs it exits with `QXI`. There is no limit by
   *   default: with an anomalous queue that never reaches its end, the run does not finish. It is
   *   best to pass one.
   * - If the callback throws, or returns an invalid action, it exits with `QXI` and propagates the
   *   error. It does not turn it into `ignore`: to carry on, the callback catches its own error and
   *   returns `{ action: 'ignore' }`.
   * - If an operation fails, it exits with `QXI` (tolerating that the session is no longer in the
   *   queue) and propagates the error. With a `SabreSessionError` it does not try to exit: the
   *   session is no longer usable.
   * - After a timeout it also sends `QXI`, in the same session, where Sabre may still be working on
   *   the previous entry. The `QXI` can fail or time out too, and that delays the original error.
   *
   * `options` applies to each call to Sabre of the run.
   */
  async process(
    request: QueueProcessRequest,
    callback: (item: QueueItem) => QueueProcessAction | Promise<QueueProcessAction>,
    options: QueueNavigationOptions = {},
  ): Promise<QueueProcessResult> {
    if (typeof request !== 'object' || request === null) fail('queue.process takes { queue, pcc?, selection?, limit? }');
    if (typeof callback !== 'function') fail('queue.process needs a callback');
    const { limit, ...access } = request;
    // El callback recibe PNR, y sobre un mensaje no hay `place`: la S se recorre a mano (ADR-028).
    if (isMessageQueue(access.queue)) fail("queue.process does not work through queue 'S', the message queue: use queue.access() and queue.ignore()");
    if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1)) fail('limit must be an integer greater than or equal to 1');

    // Si la sesión ya estaba en una cola, `access` lanza sin red: esa cola es del consumidor.
    const startedOutside = this.#state === 'outside';
    let visited = 0;
    try {
      let step = await this.access(access, options);
      while (!step.done) {
        if (limit !== undefined && visited >= limit) {
          await this.exit(options);
          return { visited, ended: 'limit' };
        }
        // Fuera de la S no hay mensajes: parseQueueStep solo los lee dentro de ella.
        if (step.kind !== 'pnr') throw new TypeError('sabre-client: queue.process received a message instead of a PNR');
        const action = await callback(step.item);
        visited++;
        step = await this.#processAction(action, options);
      }
      return { visited, ended: step.reason };
    } catch (error) {
      if (startedOutside) await this.#exitQuietly(error, options);
      throw error;
    }
  }

  async #processAction(action: unknown, options: QueueNavigationOptions): Promise<QueueStep> {
    const kind = typeof action === 'object' && action !== null ? (action as { action?: unknown }).action : undefined;
    if (kind === 'ignore') return this.ignore(options);
    if (kind === 'remove') return this.remove({}, options);
    if (kind === 'place') {
      const step = await this.place({ to: (action as { to?: QueuePlaceTarget[] }).to as QueuePlaceTarget[] }, options);
      // Dentro de una cola, `place` siempre devuelve un `QueueStep`.
      if (!('done' in step)) throw new TypeError('sabre-client: queue.place did not return a queue step');
      return step;
    }
    throw new TypeError("sabre-client: the queue.process callback must return { action: 'remove' }, { action: 'ignore' } or { action: 'place', to }");
  }

  /** Sale de la cola después de un error del recorrido, sin pisar ese error. */
  async #exitQuietly(cause: unknown, options: QueueNavigationOptions): Promise<void> {
    if (this.#state === 'outside' || cause instanceof SabreSessionError) return;
    try {
      await this.exit(options);
    } catch (error) {
      this.#context.log.emit('warn', 'sabre.queue.exitFailed', { error });
    }
  }

  /**
   * Place Queue Message (`QueuePlaceLLSRQ` 2.0.4): places a PNR on 1 to 10 queues.
   *
   * - **Inside a queue**, it places the current PNR and returns a `QueueStep` with the next one,
   *   like `ignore` and `remove`. The PNR is moved: it leaves the current queue (production, #97).
   *   The locator comes from the signature line of the PNR; `placedAt` and `placedBy` are
   *   `undefined`. With `locators` it throws `TypeError` without reaching the network: to place
   *   other PNRs, `exit()` first.
   * - **Outside a queue**, it places the `locators` (up to 6) or the PNR in the AAA, does not move
   *   anything forward and returns `{ placements, text, warnings }`.
   *
   * Each target needs `instructionCode` (0–191 or 200–254), with no default: without it, it throws
   * `TypeError` without reaching the network, because Sabre requires it inside and outside a queue.
   * It is never retried on a network failure. Errors such as `BAD PNR LOCATOR` or
   * `NEED RECEIVED FROM FIELD` come as `SabreBusinessError` (`service: 'queuePlace'`).
   *
   * A timeout is never retried either: it throws `SabreGatewayError` with `retryable: false`, and
   * Sabre may have placed the PNR. Check the queue before placing it again.
   */
  place(request: QueuePlaceRequest & { locators: readonly string[] }, options?: QueuePlaceOptions): Promise<QueuePlaceResult>;
  place(request: QueuePlaceRequest, options?: QueuePlaceOptions): Promise<QueuePlaceResponse>;
  async place(request: QueuePlaceRequest, options: QueuePlaceOptions = {}): Promise<QueuePlaceResponse> {
    if (typeof request !== 'object' || request === null) fail('queue.place takes { to, locators? }');
    const to = this.#placeTo(request.to);
    const locators = validateLocators(request.locators);
    if (this.#messages && this.#state !== 'outside') {
      fail("queue.place is not allowed inside queue 'S': what is on screen is a message, not a PNR");
    }
    if (locators.length > 0 && this.#state === 'inside') {
      fail('queue.place with locators is not allowed inside a queue, where it places the current PNR: leave with queue.exit() first');
    }
    if (locators.length > 0 && this.#state === 'unknown') {
      fail('it is unknown whether the session is still inside a queue: call queue.exit() before placing by locator');
    }
    if (to.some((target) => target.instructionCode === undefined)) {
      fail('queue.place needs instructionCode in each target: Sabre requires it, inside and outside a queue');
    }
    const send = queuePlaceRequest(queuePlacePayload(to, locators), options);
    // Fuera de una cola, colocar no toca el cursor: el estado no cambia, ni con un error.
    if (this.#state === 'outside') return parsePlaceResult(await this.#context.send(send));
    return this.#advance(send, this.#state === 'inside' ? parsePlaceStep : parsePlaceUnknown);
  }

  /** Manda una operación que avanza y actualiza `state` con el resultado. */
  #step(request: SessionRequest): Promise<QueueStep> {
    const messages = this.#messages;
    return this.#advance(request, (response) => parseQueueStep(response, { messages }));
  }

  /**
   * Manda una operación que puede mover el cursor. Un `QueueStep` fija el estado: `'outside'` con
   * el fin de cola e `'inside'` con un PNR. Cualquier otro resultado lo deja como estaba.
   */
  async #advance<T extends QueuePlaceResponse>(request: SessionRequest, parse: (response: SoapResponse) => T): Promise<T> {
    let result: T;
    try {
      result = parse(await this.#context.send(request));
    } catch (error) {
      const end = queueEndError(error, request.service);
      if (end !== undefined) {
        this.#state = 'outside';
        return endStep([...end.error.warnings], end.reason, end.error.raw) as T;
      }
      this.#onError(error);
      throw error;
    }
    if ('done' in result) this.#state = result.done ? 'outside' : 'inside';
    return result;
  }

  /**
   * Qué pasa con `state` cuando una operación de cola falla. Los `TypeError` del uso exclusivo y
   * los errores de sesión no lo tocan: no llegaron a Sabre, o la sesión ya no sirve. Dentro de una
   * cola, cualquier otro error deja `'unknown'`. Fuera, solo lo que no es un rechazo claro de
   * Sabre (fallo de red, cancelación, respuesta ilegible).
   */
  #onError(error: unknown): void {
    if (error instanceof TypeError || error instanceof SabreSessionError) return;
    if (this.#state === 'outside' && rejectedBySabre(error)) return;
    this.#state = 'unknown';
  }

  #placeTo(to: unknown): ResolvedPlaceTarget[] {
    if (!Array.isArray(to) || to.length === 0 || to.length > MAX_PLACE_TO) {
      fail(`to must be a list of 1 to ${MAX_PLACE_TO} queues`);
    }
    return to.map((target: unknown, index) => {
      if (typeof target !== 'object' || target === null) fail(`to[${index}] must be { queue, pcc?, instructionCode }`);
      const { queue, pcc, instructionCode } = target as { queue?: unknown; pcc?: unknown; instructionCode?: unknown };
      validateQueueRef(queue, `to[${index}].queue`);
      if (instructionCode !== undefined && !isInstructionCode(instructionCode)) {
        fail(`to[${index}].instructionCode must be an integer from 0 to 191 or from 200 to 254`);
      }
      return {
        queue,
        pcc: this.#pcc(pcc, `to[${index}].pcc`),
        ...(instructionCode === undefined ? {} : { instructionCode }),
      };
    });
  }

  #requireQueue(operation: string): void {
    if (this.#state === 'outside') fail(`queue.${operation} needs to be inside a queue: enter with queue.access()`);
  }

  #pcc(value: unknown, label: string): string {
    if (value === undefined) return this.#context.pcc;
    if (!isPseudoCityCode(value)) fail(`${label} must have 3 or 4 alphanumeric characters`);
    return value;
  }

  #removeFrom(from: unknown): Array<{ queue: QueueRef; pcc: string }> {
    if (from === undefined) return [];
    if (!Array.isArray(from) || from.length === 0 || from.length > MAX_REMOVE_FROM) {
      fail(`from must be a list of 1 to ${MAX_REMOVE_FROM} queues`);
    }
    return from.map((target: unknown, index) => {
      if (typeof target !== 'object' || target === null) fail(`from[${index}] must be { queue, pcc? }`);
      const { queue, pcc } = target as { queue?: unknown; pcc?: unknown };
      validateQueueRef(queue, `from[${index}].queue`);
      return { queue, pcc: this.#pcc(pcc, `from[${index}].pcc`) };
    });
  }
}

function validateLocators(locators: unknown): string[] {
  if (locators === undefined) return [];
  if (!Array.isArray(locators) || locators.length === 0 || locators.length > MAX_PLACE_LOCATORS) {
    fail(`locators must be a list of 1 to ${MAX_PLACE_LOCATORS} locators`);
  }
  return locators.map((locator: unknown, index) => {
    if (typeof locator !== 'string' || locator.trim() === '') fail(`locators[${index}] must be a non-empty string`);
    return locator;
  });
}

/**
 * La cola o el rango de `count` y `activity`, validados. Son excluyentes: con los dos, Sabre
 * responde `Client.Validation` (#213). Devuelve solo los que vinieron.
 */
function validateQueueTarget(request: { queue?: unknown; range?: unknown }, operation: string): { queue?: QueueRef; range?: QueueRange } {
  const { queue, range } = request;
  if (queue !== undefined) validateQueueRef(queue, 'queue');
  if (range !== undefined) validateQueueRange(range, 'range');
  if (queue !== undefined && range !== undefined) fail(`${operation} takes queue or range, not both: Sabre does not combine them`);
  return { ...(queue === undefined ? {} : { queue }), ...(range === undefined ? {} : { range }) };
}

function validateSelection(selection: unknown): QueueSelection[] {
  if (selection === undefined) return [];
  if (!Array.isArray(selection)) fail('selection must be a list of { function, criteria }');
  if (selection.length > MAX_SELECTIONS) fail(`selection accepts up to ${MAX_SELECTIONS} filters`);
  return selection.map((filter: unknown, index) => {
    const { function: fn, criteria } = (typeof filter === 'object' && filter !== null ? filter : {}) as {
      function?: unknown;
      criteria?: unknown;
    };
    if (typeof fn !== 'string' || fn.trim() === '') fail(`selection[${index}].function must be a non-empty string`);
    if (typeof criteria !== 'string' || criteria.trim() === '') {
      fail(`selection[${index}].criteria must be a non-empty string`);
    }
    return { function: fn, criteria };
  });
}

// Módulo de dominio `session.queue` (Queue Management). Las operaciones viven en la sesión porque
// necesitan su estado. Ver sabre-wiki/wiki/sdk/tier-3-sesion-y-colas-soap.md (punto 2 y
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
 * Dónde está la sesión respecto de las colas: `'outside'`, `'inside'` (hay un PNR de una cola en
 * el AAA) o `'unknown'` (una operación falló dentro de una cola, o un `access` falló sin respuesta
 * de Sabre, y no se sabe si Sabre dejó la sesión adentro). De `'unknown'` se sale con `exit()`.
 */
export type QueueState = 'outside' | 'inside' | 'unknown';

/** Qué hacer con un PNR en `queue.process`. */
export type QueueProcessAction = { action: 'remove' } | { action: 'ignore' } | { action: 'place'; to: readonly QueuePlaceTarget[] };

export interface QueueProcessRequest extends QueueAccessRequest {
  /** Cuántos PNR visitar como máximo. Al llegar, sale con `QXI`. Sin tope por defecto. */
  limit?: number;
}

export interface QueueProcessResult {
  /** Cuántos PNR se pasaron al callback. */
  visited: number;
  /** Por qué terminó: el fin de cola, una cola vacía al entrar, o `limit`. */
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
   * Si la sesión está dentro de una cola. Lo lleva el SDK: `access` con un PNR la deja en
   * `'inside'`, y el fin de cola o `exit()`, en `'outside'`.
   */
  get state(): QueueState {
    return this.#state;
  }

  /**
   * Get Queue Count (`QueueCountLLSRQ` 2.2.1): cuántos mensajes o PNR hay en cada cola del PCC,
   * más los totales. Cada `queue` de la respuesta se puede pasar tal cual a las demás operaciones
   * de cola.
   *
   * Sin filtros cuenta todo el PCC. Con `queue`, solo esa cola; con `range`, cada cola del rango,
   * también las vacías. Con `selection` (que necesita `queue`), solo los PNR que cumplen: con el
   * mismo `QD`, da lo mismo que `list` (CERT y producción, #213).
   *
   * Se puede llamar dentro o fuera de una cola, y no cambia `state`. Es una lectura: se reintenta
   * ante fallos transitorios. Lanzan `TypeError` sin red: un PCC que no tiene 3 o 4 caracteres
   * alfanuméricos, una `queue` o un `range` inválidos, `queue` y `range` juntos, una `selection`
   * inválida (como en `access`) o una `selection` sin `queue`.
   */
  async count(request: QueueCountRequest = {}, options: QueueCountOptions = {}): Promise<QueueCountResponse> {
    if (typeof request !== 'object' || request === null) fail('queue.count recibe { pcc?, queue?, range?, selection? }');
    const pcc = this.#pcc(request.pcc, 'pcc');
    const { queue, range } = validateQueueTarget(request, 'queue.count');
    const selection = validateSelection(request.selection);
    if (selection.length > 0 && queue === undefined) {
      fail(
        range === undefined
          ? 'selection en count necesita queue: sin cola, Sabre responde QUEUE SELECTED NOT VALID OR CLOSED'
          : 'selection en count necesita queue, no range: con un rango, Sabre responde KEYS NOT ALLOWED',
      );
    }
    const target = { ...(queue === undefined ? {} : { queue }), ...(range === undefined ? {} : { range }), ...(selection.length === 0 ? {} : { selection }) };
    const response = await this.#context.send(queueCountRequest(pcc, options, target));
    return parseQueueCountResponse(response);
  }

  /**
   * Get Queue Activity (`QueueAnalysisLLSRQ` 2.0.0, el `QA` del host): por cada cola del PCC, los
   * ocho contadores de actividad (`numMessages`, `ended`, `ignored`, `moved`, `removed`,
   * `transferred`, `leftMessageToContact` y `unableToReach`), más los totales. Cada `queue` se puede
   * pasar tal cual a las demás operaciones de cola. Ninguna fuente dice desde cuándo cuentan
   * (Q-097): el SDK los devuelve sin interpretar.
   *
   * Se puede llamar dentro o fuera de una cola, y no cambia `state`. Es una lectura: se reintenta
   * ante fallos transitorios. No pide duty code 9 (CERT y producción, Q-098).
   *
   * Sin filtros analiza todo el PCC. Con `queue`, solo esa cola; con `range`, cada cola del rango,
   * también las que tienen todos los contadores en 0. Lanzan `TypeError` sin red: un PCC que no
   * tiene 3 o 4 caracteres alfanuméricos, una `queue` o un `range` inválidos, y `queue` y `range`
   * juntos.
   */
  async activity(request: QueueActivityRequest = {}, options: QueueActivityOptions = {}): Promise<QueueActivityResponse> {
    if (typeof request !== 'object' || request === null) fail('queue.activity recibe { pcc?, queue?, range? }');
    const pcc = this.#pcc(request.pcc, 'pcc');
    const target = validateQueueTarget(request, 'queue.activity');
    const response = await this.#context.send(queueActivityRequest(pcc, options, target));
    return parseQueueActivityResponse(response);
  }

  /**
   * La lista de localizadores de una cola (`QueueAccessLLSRQ` con `List`), sin recorrerla. Con
   * `primaryPassenger: true`, cada entrada trae también el pasajero principal. Una cola vacía da
   * una lista vacía.
   *
   * No pagina: Sabre devuelve la cola entera en una respuesta, también con más de 1000 PNR. Con
   * `selection`, solo los PNR que cumplen el filtro; Sabre acepta solo `QD` o `AK` en la lista.
   *
   * No cambia `state`. Es una lectura: se reintenta ante fallos transitorios. Lanza `TypeError`
   * sin red si `queue` o `pcc` no son válidos, si `primaryPassenger` no es un boolean, o si
   * `selection` no es válida o trae un código que no es `QD` ni `AK`.
   */
  async list(request: QueueListRequest, options: QueueListOptions = {}): Promise<QueueListResponse> {
    if (typeof request !== 'object' || request === null) fail('queue.list recibe { queue, pcc?, primaryPassenger?, selection? }');
    validateQueueRef(request.queue, 'queue');
    // Sabre no lista la cola de mensajes de ninguna forma: INVALID ENTRY con Number="S" (ADR-028).
    if (isMessageQueue(request.queue)) fail("la cola 'S' es la de mensajes del PCC: no tiene PNR y Sabre no la lista");
    const pcc = this.#pcc(request.pcc, 'pcc');
    const { primaryPassenger = false } = request;
    if (typeof primaryPassenger !== 'boolean') fail('primaryPassenger debe ser un boolean');
    const selection = validateSelection(request.selection);
    selection.forEach((filter, index) => {
      // Sabre: VALID SELECTION CODE FOR QUEUE LIST ARE QD OR AK (producción, #155).
      if (!LIST_SELECTION_FUNCTIONS.includes(filter.function)) {
        fail(`selection[${index}].function en list solo puede ser ${LIST_SELECTION_FUNCTIONS.join(' o ')}: Sabre no acepta otro código en la lista`);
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
   * Access Queue (`QueueAccessLLSRQ` 2.1.1): entra a una cola y devuelve su primer PNR
   * (`kind: 'pnr'`). En la cola `S`, la de mensajes, devuelve el primer mensaje
   * (`kind: 'message'`), y `ignore` pasa al siguiente sin borrarlo (CERT, 2026-11-06). Una cola
   * vacía, o sin PNR que cumplan `selection`, devuelve `{ done: true }` y la sesión sigue afuera.
   *
   * Lanza `TypeError` sin red si la sesión ya está dentro de una cola (o en `'unknown'`: hay que
   * llamar a `exit()` primero), si `queue` no es de 0 a 511 o `{ name }`, o con más de 8 filtros.
   * Mueve el cursor: nunca se reintenta ante un fallo de red, y ese fallo deja `state` en
   * `'unknown'`.
   */
  async access(request: QueueAccessRequest, options: QueueAccessOptions = {}): Promise<QueueStep> {
    if (this.#state === 'inside') fail('la sesión ya está dentro de una cola: sal con queue.exit() antes de entrar a otra');
    if (this.#state === 'unknown') fail('no se sabe si la sesión sigue dentro de una cola: llama a queue.exit() antes de entrar');
    if (typeof request !== 'object' || request === null) fail('queue.access recibe { queue, pcc?, selection? }');
    validateQueueRef(request.queue, 'queue');
    const pcc = this.#pcc(request.pcc, 'pcc');
    const selection = validateSelection(request.selection);
    this.#messages = isMessageQueue(request.queue);
    return this.#step(queueAccessRequest(queueAccessPayload(request.queue, pcc, selection), 'queue.access', options));
  }

  /**
   * Deja el PNR actual en la cola y pasa al siguiente (`I`). Fuera de una cola lanza `TypeError`
   * sin red.
   */
  async ignore(options: QueueNavigationOptions = {}): Promise<QueueStep> {
    this.#requireQueue('ignore');
    return this.#step(queueAccessRequest(queueNavigationPayload('I'), navigationOperation('I'), options));
  }

  /**
   * Saca el PNR actual de la cola y pasa al siguiente (`QR`). Con `from` (de 1 a 3 colas), lo saca
   * de esas colas a la vez. Fuera de una cola lanza `TypeError` sin red. En la cola `S` manda `QR`
   * igual, pero no hay evidencia de qué hace Sabre con el mensaje.
   */
  async remove(request: QueueRemoveRequest = {}, options: QueueNavigationOptions = {}): Promise<QueueStep> {
    this.#requireQueue('remove');
    const from = this.#removeFrom(request.from);
    return this.#step(queueAccessRequest(queueNavigationPayload('QR', from), navigationOperation('QR'), options));
  }

  /**
   * Sale de la cola sin cerrar la transacción (`QXI`) y deja `state` en `'outside'`. Fuera de una
   * cola lanza `TypeError` sin red. En `'unknown'` manda `QXI` igual y, si Sabre lo rechaza con
   * `CANNOT DO THIS IF OFF QUEUE` (la sesión ya no estaba en una cola), lo da por bueno. Cualquier
   * otro error lanza y deja `'unknown'`.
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
   * Recorre una cola: entra con `access`, llama a `callback` con cada PNR, ejecuta la acción que
   * devuelve (`remove`, `ignore` o `place`) y termina en el fin de cola. No hace nada que no se
   * pueda hacer con las primitivas.
   *
   * - Con `limit`, después de visitar esa cantidad de PNR sale con `QXI`. No tiene tope por
   *   defecto: con una cola anómala que nunca llega al fin, el recorrido no termina. Conviene
   *   pasarlo.
   * - Si el callback lanza, o devuelve una acción inválida, sale con `QXI` y propaga el error. No
   *   lo convierte en `ignore`: para seguir de largo, el callback atrapa su error y devuelve
   *   `{ action: 'ignore' }`.
   * - Si una operación falla, sale con `QXI` (tolerando que la sesión ya no esté en la cola) y
   *   propaga el error. Con un `SabreSessionError` no intenta salir: la sesión ya no sirve.
   * - After a timeout it also sends `QXI`, in the same session, where Sabre may still be working on
   *   the previous entry. The `QXI` can fail or time out too, and that delays the original error.
   *
   * `options` se aplica a cada llamada a Sabre del recorrido.
   */
  async process(
    request: QueueProcessRequest,
    callback: (item: QueueItem) => QueueProcessAction | Promise<QueueProcessAction>,
    options: QueueNavigationOptions = {},
  ): Promise<QueueProcessResult> {
    if (typeof request !== 'object' || request === null) fail('queue.process recibe { queue, pcc?, selection?, limit? }');
    if (typeof callback !== 'function') fail('queue.process necesita un callback');
    const { limit, ...access } = request;
    // El callback recibe PNR, y sobre un mensaje no hay `place`: la S se recorre a mano (ADR-028).
    if (isMessageQueue(access.queue)) fail("queue.process no recorre la cola 'S', la de mensajes: usa queue.access() e queue.ignore()");
    if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1)) fail('limit debe ser un entero mayor o igual a 1');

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
        if (step.kind !== 'pnr') throw new TypeError('sabre-client: queue.process recibió un mensaje en vez de un PNR');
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
      if (!('done' in step)) throw new TypeError('sabre-client: queue.place no devolvió un paso de la cola');
      return step;
    }
    throw new TypeError("sabre-client: el callback de queue.process debe devolver { action: 'remove' }, { action: 'ignore' } o { action: 'place', to }");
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
   * Place Queue Message (`QueuePlaceLLSRQ` 2.0.4): coloca un PNR en 1 a 10 colas.
   *
   * - **Dentro de una cola**, coloca el PNR actual y devuelve un `QueueStep` con el siguiente,
   *   como `ignore` y `remove`. El PNR se mueve: sale de la cola en curso (producción, #97). El localizador sale de la línea de firma del PNR; `placedAt` y
   *   `placedBy` quedan en `undefined`. Con `locators` lanza `TypeError` sin red: para colocar
   *   otros PNR, primero `exit()`.
   * - **Fuera de una cola**, coloca los `locators` (hasta 6) o el PNR del AAA, no avanza nada y
   *   devuelve `{ placements, text, warnings }`.
   *
   * Cada destino necesita `instructionCode` (0–191 o 200–254), sin valor por defecto: sin él
   * lanza `TypeError` sin red, porque Sabre lo exige dentro y fuera de una cola. Nunca se
   * reintenta ante un fallo de red. Errores como `BAD PNR LOCATOR` o `NEED RECEIVED FROM FIELD`
   * salen como `SabreBusinessError` (`service: 'queuePlace'`).
   *
   * A timeout is never retried either: it throws `SabreGatewayError` with `retryable: false`, and
   * Sabre may have placed the PNR. Check the queue before placing it again.
   */
  place(request: QueuePlaceRequest & { locators: readonly string[] }, options?: QueuePlaceOptions): Promise<QueuePlaceResult>;
  place(request: QueuePlaceRequest, options?: QueuePlaceOptions): Promise<QueuePlaceResponse>;
  async place(request: QueuePlaceRequest, options: QueuePlaceOptions = {}): Promise<QueuePlaceResponse> {
    if (typeof request !== 'object' || request === null) fail('queue.place recibe { to, locators? }');
    const to = this.#placeTo(request.to);
    const locators = validateLocators(request.locators);
    if (this.#messages && this.#state !== 'outside') {
      fail("queue.place no se puede dentro de la cola 'S': lo que hay en pantalla es un mensaje, no un PNR");
    }
    if (locators.length > 0 && this.#state === 'inside') {
      fail('queue.place con locators no se puede dentro de una cola, donde coloca el PNR actual: sal con queue.exit() antes');
    }
    if (locators.length > 0 && this.#state === 'unknown') {
      fail('no se sabe si la sesión sigue dentro de una cola: llama a queue.exit() antes de colocar por localizador');
    }
    if (to.some((target) => target.instructionCode === undefined)) {
      fail('queue.place necesita instructionCode en cada destino: Sabre lo exige, dentro y fuera de una cola');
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
      fail(`to debe ser una lista de 1 a ${MAX_PLACE_TO} colas`);
    }
    return to.map((target: unknown, index) => {
      if (typeof target !== 'object' || target === null) fail(`to[${index}] debe ser { queue, pcc?, instructionCode }`);
      const { queue, pcc, instructionCode } = target as { queue?: unknown; pcc?: unknown; instructionCode?: unknown };
      validateQueueRef(queue, `to[${index}].queue`);
      if (instructionCode !== undefined && !isInstructionCode(instructionCode)) {
        fail(`to[${index}].instructionCode debe ser un entero de 0 a 191 o de 200 a 254`);
      }
      return {
        queue,
        pcc: this.#pcc(pcc, `to[${index}].pcc`),
        ...(instructionCode === undefined ? {} : { instructionCode }),
      };
    });
  }

  #requireQueue(operation: string): void {
    if (this.#state === 'outside') fail(`queue.${operation} necesita estar dentro de una cola: entra con queue.access()`);
  }

  #pcc(value: unknown, label: string): string {
    if (value === undefined) return this.#context.pcc;
    if (!isPseudoCityCode(value)) fail(`${label} debe tener 3 o 4 caracteres alfanuméricos`);
    return value;
  }

  #removeFrom(from: unknown): Array<{ queue: QueueRef; pcc: string }> {
    if (from === undefined) return [];
    if (!Array.isArray(from) || from.length === 0 || from.length > MAX_REMOVE_FROM) {
      fail(`from debe ser una lista de 1 a ${MAX_REMOVE_FROM} colas`);
    }
    return from.map((target: unknown, index) => {
      if (typeof target !== 'object' || target === null) fail(`from[${index}] debe ser { queue, pcc? }`);
      const { queue, pcc } = target as { queue?: unknown; pcc?: unknown };
      validateQueueRef(queue, `from[${index}].queue`);
      return { queue, pcc: this.#pcc(pcc, `from[${index}].pcc`) };
    });
  }
}

function validateLocators(locators: unknown): string[] {
  if (locators === undefined) return [];
  if (!Array.isArray(locators) || locators.length === 0 || locators.length > MAX_PLACE_LOCATORS) {
    fail(`locators debe ser una lista de 1 a ${MAX_PLACE_LOCATORS} localizadores`);
  }
  return locators.map((locator: unknown, index) => {
    if (typeof locator !== 'string' || locator.trim() === '') fail(`locators[${index}] debe ser un string no vacío`);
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
  if (queue !== undefined && range !== undefined) fail(`${operation} recibe queue o range, no los dos: Sabre no los combina`);
  return { ...(queue === undefined ? {} : { queue }), ...(range === undefined ? {} : { range }) };
}

function validateSelection(selection: unknown): QueueSelection[] {
  if (selection === undefined) return [];
  if (!Array.isArray(selection)) fail('selection debe ser una lista de { function, criteria }');
  if (selection.length > MAX_SELECTIONS) fail(`selection admite hasta ${MAX_SELECTIONS} filtros`);
  return selection.map((filter: unknown, index) => {
    const { function: fn, criteria } = (typeof filter === 'object' && filter !== null ? filter : {}) as {
      function?: unknown;
      criteria?: unknown;
    };
    if (typeof fn !== 'string' || fn.trim() === '') fail(`selection[${index}].function debe ser un string no vacío`);
    if (typeof criteria !== 'string' || criteria.trim() === '') {
      fail(`selection[${index}].criteria debe ser un string no vacío`);
    }
    return { function: fn, criteria };
  });
}

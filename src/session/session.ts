// Ciclo de vida de la sesión SOAP: `SessionCreateRQ` (2.0.0 o 1.0.0) y `SessionCloseRQ` 1.0.1,
// con uso exclusivo. Ver ADR-018 (punto 1 y
// decisiones de la revisión), wiki/entities/create-session.md y gestion-de-sesion-soap.md.
import type { RequestOptions } from '../air/bargain-finder-max.js';
import { SabreError, SabreGatewayError, SabreSessionError, type SabreSessionErrorKind } from '../errors/index.js';
import { asArray, type SoapRequest, type SoapResponse, type SoapSecurity, type SoapTransport, textOf } from '../http/soap-transport.js';
import { xmlEscape } from '../http/xml-escape.js';
import { QueueManagement } from '../queue/queue-management.js';
import { SessionReporting } from '../reporting/session-reporting.js';
import { SessionReservation } from '../reservation/session-reservation.js';
import { commandToken, parseSabreCommandResponse, type SabreCommandOptions, type SabreCommandResponse, sabreCommandRequest } from './command.js';
import type { SessionCredentials } from './credentials.js';

const OTA_NAMESPACE = 'http://www.opentravel.org/OTA/2002/11';
const SWS_NAMESPACE = 'http://webservices.sabre.com';

/** Lo que una operación pide al transporte. La sesión agrega `CPAId`, `ConversationId` y el token. */
export type SessionRequest = Omit<SoapRequest, 'cpaId' | 'conversationId' | 'security'>;

/**
 * Método interno por el que las operaciones de la sesión (cola, ping) llaman a Sabre. Va con un
 * símbolo que no se exporta del paquete para no sumar superficie pública.
 */
export const sessionSend: unique symbol = Symbol('sabre-client.session.send');

/**
 * Cambio interno del sobre de la sesión: el token y el `CPAId`. Interno, solo para scripts de
 * prueba de Q-143; se reemplaza o se quita cuando se decida el diseño de ADR-034. Va con un
 * símbolo que no se exporta del paquete (igual que `sessionSend`): no suma superficie pública.
 */
export const sessionSecurity: unique symbol = Symbol('sabre-client.session.security');

/** Lo que `sessionSecurity` puede cambiar; lo que no se pasa queda como está. */
export interface SessionSecurityChange {
  /** Token nuevo (`ContextChangeRS` con `SecurityToken Updated="true"`): el anterior queda inválido. */
  token?: string;
  /** `eb:CPAId` de los requests siguientes, en vez del PCC de las credenciales. */
  cpaId?: string;
}

function fail(message: string): never {
  throw new TypeError(`sabre-client: ${message}`);
}

/**
 * `USG_*` que dejan la sesión inutilizable (punto 4). Una sesión vencida en producción devuelve
 * `USG_INVALID_SECURITY_TOKEN` (#95, 2026-11-02): HTTP 500, `faultcode`
 * `soap-env:Client.InvalidSecurityToken`, y el código solo en el `detail`. `USG_AUTHENTICATION_FAILED`
 * sigue como `'expired'` de forma tentativa: no se observó con una sesión abierta.
 */
const SESSION_ERROR_KINDS: ReadonlyMap<string, SabreSessionErrorKind> = new Map([
  ['USG_RESOURCE_UNAVAILABLE', 'limit'],
  ['USG_INVALID_SESSION', 'invalid'],
  ['USG_INVALID_SECURITY_TOKEN', 'expired'],
  ['USG_AUTHENTICATION_FAILED', 'expired'],
  ['USG_RESOURCE_BLOCKED', 'blocked'],
]);

/**
 * Al abrir todavía no hay sesión que pueda vencer ni usarse en paralelo: ahí un
 * `USG_AUTHENTICATION_FAILED` son credenciales mal configuradas, y sigue como `SabreGatewayError`.
 */
const OPEN_ERROR_KINDS: ReadonlySet<SabreSessionErrorKind> = new Set(['limit', 'blocked']);

/** Convierte un fault de sesión en `SabreSessionError`; cualquier otro error sale igual. */
export function toSessionError(error: unknown, allowed?: ReadonlySet<SabreSessionErrorKind>): unknown {
  if (!(error instanceof SabreGatewayError) || error instanceof SabreSessionError) return error;
  if (error.protocol !== 'soap' || error.code === undefined) return error;
  const kind = SESSION_ERROR_KINDS.get(error.code);
  if (kind === undefined || (allowed !== undefined && !allowed.has(kind))) return error;
  return new SabreSessionError(error.message, {
    kind,
    code: error.code,
    retryable: error.retryable,
    raw: error.raw,
    cause: error.cause,
    ...(error.status === undefined ? {} : { status: error.status }),
  });
}

/** Options of `openSession`. */
export interface OpenSessionOptions extends RequestOptions {
  /**
   * Sends `OTA_PingRQ` when the session has been idle for 13 minutes, before it expires at 15. Off
   * by default: in serverless or edge runtimes a timer does not survive between invocations. There,
   * prefer one `withSession` per run, or a `ping()` before reusing the session.
   *
   * A call made while that ping is in flight waits for it. If the ping hangs, the wait lasts up to
   * the client's `timeoutInMs`; the call's own `timeoutInMs` and `signal` do not shorten it. A ping
   * that times out is not repeated, and it turns `keepAlive` off.
   */
  keepAlive?: boolean;
  /**
   * Timeout of each attempt, in milliseconds, response body included; overrides the client's.
   * `Infinity` disables it. It only applies to opening the session, not to the calls made in it.
   *
   * A timeout throws `SabreGatewayError` with `retryable: false`, and it is never retried: Sabre may
   * have opened the session. Its token never arrived, so it cannot be closed: it stays open until it
   * expires from inactivity, and meanwhile it counts towards the limit of 50. Do not reopen in a loop.
   */
  timeoutInMs?: number;
}

/** Inactividad a la que `keepAlive` manda el ping: 2 minutos antes de los 15 del vencimiento. */
export const KEEP_ALIVE_IDLE_MS = 13 * 60_000;

/**
 * A SOAP session opened with `SessionCreateRQ`. It is exclusive: Sabre does not allow concurrent
 * calls in the same session (`USG_INVALID_SESSION`), so a second call while another one is in
 * flight throws `TypeError` without calling the network. Close it with `close()`; if it was opened
 * with `withSession`, it closes on its own.
 */
export class SabreSession {
  /** Queue Management: count, work through and place on queues, inside this session. */
  readonly queue: QueueManagement;
  /** The reservation: the history of a PNR, inside this session. */
  readonly reservation: SessionReservation;
  /** Reports of the PCC: the day's sales (`dailySalesSummary`), inside this session. */
  readonly reporting: SessionReporting;
  readonly #transport: SoapTransport;
  readonly #pcc: string;
  readonly #conversationId: string;
  #security: SoapSecurity;
  #cpaId: string;
  #busy = false;
  #closing: Promise<void> | undefined;
  /** El `SabreSessionError` que dejó la sesión inutilizable. */
  #unusable: SabreSessionError | undefined;
  /** Última vez que Sabre respondió en esta sesión (`Date.now()`). */
  #lastActivity = Date.now();
  #keepAliveTimer: ReturnType<typeof setTimeout> | undefined;
  /** El ping de `keepAlive` en vuelo: las llamadas del consumidor lo esperan en vez de chocar. */
  #keepAlivePing: Promise<void> | undefined;

  static {
    // `await using` es un extra: solo si el runtime tiene el símbolo (Node 22 no tiene la
    // sintaxis nativa, y algunos runtimes edge no tienen el símbolo).
    // biome-ignore lint/complexity/noThisInStatic: en el bloque `static`, `this` es la propia clase.
    installAsyncDispose(this.prototype, (Symbol as { asyncDispose?: symbol }).asyncDispose);
  }

  /** @internal Se crea con `SabreLegacy.openSession()`. */
  constructor(internal: {
    transport: SoapTransport;
    pcc: string;
    conversationId: string;
    token: string;
    keepAlive: boolean;
  }) {
    this.#transport = internal.transport;
    this.#pcc = internal.pcc;
    this.#conversationId = internal.conversationId;
    this.#security = { binarySecurityToken: internal.token };
    this.#cpaId = internal.pcc;
    this.queue = new QueueManagement({
      send: (request) => this[sessionSend](request),
      pcc: internal.pcc,
      log: internal.transport.log,
    });
    this.reservation = new SessionReservation({ send: (request) => this[sessionSend](request), log: internal.transport.log });
    this.reporting = new SessionReporting({ send: (request) => this[sessionSend](request), pcc: internal.pcc });
    if (internal.keepAlive) this.#scheduleKeepAlive(KEEP_ALIVE_IDLE_MS);
  }

  /**
   * Milliseconds since Sabre's last response in this session; `0` while a call is in flight. Sabre
   * closes the session after 15 minutes of inactivity.
   */
  get idleMs(): number {
    return this.#busy ? 0 : Math.max(0, Date.now() - this.#lastActivity);
  }

  /**
   * Sends `OTA_PingRQ`, which resets the inactivity counter without touching the AAA. It is not
   * needed while working through a queue: each operation already resets it.
   */
  async ping(options: RequestOptions = {}): Promise<void> {
    checkPingResponse(await this[sessionSend]({ ...pingRequest(), ...options }));
  }

  /**
   * Sends a host command (`SabreCommandLLSRQ` 2.0.0) and returns the screen as text, without
   * interpreting it. It is an escape hatch: no types and no guarantees, and a command can change
   * the PCC's configuration or issue tickets. The command is sent as is; the Sabre Red separator
   * (`‡`) is written `¥`. No retries unless `{ idempotent: true }`, for read-only commands. The
   * screen comes untrimmed, and more than 1023 characters (counted the way Sabre does) throws
   * without reaching the network.
   */
  async command(command: string, options: SabreCommandOptions = {}): Promise<SabreCommandResponse> {
    const request = sabreCommandRequest(command, options);
    this.#transport.log.emit('debug', 'sabre.session.command', { command: commandToken(command) });
    return parseSabreCommandResponse(await this[sessionSend](request));
  }

  /**
   * Closes the session with `SessionCloseRQ`: Sabre discards the AAA and invalidates the token. It
   * is idempotent: later calls return the same promise, without going back to the network. If the
   * close fails, the session is closed anyway on the SDK's side; Sabre's expires on its own after
   * 15 minutes. An unusable session (see `SabreSessionError`) is closed without reaching the
   * network: Sabre no longer recognizes it.
   */
  close(options: RequestOptions = {}): Promise<void> {
    if (this.#closing !== undefined) return this.#closing;
    if (this.#busy && this.#keepAlivePing === undefined) {
      return Promise.reject(new TypeError('sabre-client: session busy'));
    }
    this.#stopKeepAlive();
    if (this.#unusable !== undefined) {
      this.#closing = Promise.resolve();
      return this.#closing;
    }
    // Si el ping de `keepAlive` está en vuelo, el cierre sale cuando termina.
    const before = this.#keepAlivePing ?? Promise.resolve();
    this.#closing = before.then(() => this.#sendClose(options));
    return this.#closing;
  }

  /** @internal Una llamada a Sabre dentro de la sesión, con uso exclusivo. */
  async [sessionSend](request: SessionRequest): Promise<SoapResponse> {
    if (this.#keepAlivePing !== undefined && this.#closing === undefined) await this.#keepAlivePing;
    return this.#send(request);
  }

  /**
   * @internal Interno, solo para scripts de prueba de Q-143; se reemplaza o se quita cuando se
   * decida el diseño de ADR-034. Cambia el token y/o el `CPAId` de todos los requests siguientes,
   * `close` incluido. Sin campos no cambia nada. No toca la red.
   */
  [sessionSecurity](change: SessionSecurityChange): void {
    const { token, cpaId } = change;
    if (token !== undefined) {
      if (typeof token !== 'string' || token.trim() === '') fail('token must be a non-empty string');
      this.#security = { binarySecurityToken: token };
    }
    if (cpaId !== undefined) {
      if (typeof cpaId !== 'string' || cpaId.trim() === '') fail('cpaId must be a non-empty string');
      this.#cpaId = cpaId;
    }
  }

  async #send(request: SessionRequest): Promise<SoapResponse> {
    if (this.#closing !== undefined) fail('session closed');
    if (this.#unusable !== undefined) {
      throw new TypeError(`sabre-client: session unusable (${this.#unusable.kind})`, { cause: this.#unusable });
    }
    if (this.#busy) fail('session busy');
    this.#busy = true;
    try {
      const response = await this.#transport.request({ ...request, ...this.#envelopeFields() });
      this.#touch();
      return response;
    } catch (error) {
      if (reachedSabre(error)) this.#touch();
      throw this.#markUnusable(error);
    } finally {
      this.#busy = false;
    }
  }

  async #sendClose(options: RequestOptions): Promise<void> {
    if (this.#unusable !== undefined) return;
    // SessionCloseRQ queda fuera de onRawRequest, como las demás llamadas de auth (ADR-029).
    const { onRawRequest: _skipped, ...closeOptions } = options;
    this.#busy = true;
    try {
      await this.#transport.request({
        service: 'sessionClose',
        action: 'SessionCloseRQ',
        payload: `<SessionCloseRQ Version="1.0.1"><POS><Source PseudoCityCode="${xmlEscape(this.#pcc)}"/></POS></SessionCloseRQ>`,
        ...this.#envelopeFields(),
        // Solo se reintenta ante `USG_*_BUSY`: tras un fallo de red no se sabe si ya se cerró.
        idempotent: false,
        operation: 'close',
        ...closeOptions,
      });
    } catch (error) {
      throw this.#markUnusable(error);
    } finally {
      this.#busy = false;
    }
    this.#transport.log.emit('info', 'sabre.session.close', { pseudoCityCode: this.#pcc });
  }

  /** Un error de sesión deja la sesión inutilizable. No se reabre sola: el cursor ya se perdió. */
  #markUnusable(error: unknown): unknown {
    const mapped = toSessionError(error);
    if (mapped instanceof SabreSessionError) {
      this.#unusable = mapped;
      this.#stopKeepAlive();
    }
    return mapped;
  }

  #touch(): void {
    this.#lastActivity = Date.now();
  }

  #envelopeFields(): Pick<SoapRequest, 'cpaId' | 'conversationId' | 'security'> {
    return { cpaId: this.#cpaId, conversationId: this.#conversationId, security: this.#security };
  }

  /**
   * Un solo timer, que se reprograma según `idleMs`: cada respuesta de Sabre corre el ping. Si el
   * ping falla (ya con los reintentos del transporte; un timeout no se reintenta), se avisa con un
   * `warn` y `keepAlive` se apaga: reintentar sin fin no tiene sentido con una sesión que vence a los
   * 15 minutos.
   */
  #scheduleKeepAlive(delayMs: number): void {
    const timer = setTimeout(() => this.#onKeepAlive(), delayMs);
    // Que el timer no mantenga vivo el proceso si el consumidor se olvida de cerrar (Node).
    (timer as { unref?: () => void }).unref?.();
    this.#keepAliveTimer = timer;
  }

  #onKeepAlive(): void {
    this.#keepAliveTimer = undefined;
    if (this.#closing !== undefined || this.#unusable !== undefined) return;
    if (this.#busy) {
      this.#scheduleKeepAlive(KEEP_ALIVE_IDLE_MS);
      return;
    }
    const remaining = KEEP_ALIVE_IDLE_MS - this.idleMs;
    if (remaining > 0) {
      this.#scheduleKeepAlive(remaining);
      return;
    }
    this.#keepAlivePing = this.#send(pingRequest()).then(
      () => {
        if (this.#closing === undefined && this.#unusable === undefined) this.#scheduleKeepAlive(KEEP_ALIVE_IDLE_MS);
      },
      (error: unknown) => {
        this.#transport.log.emit('warn', 'sabre.session.keepAliveFailed', { error });
      },
    );
    void this.#keepAlivePing.finally(() => {
      this.#keepAlivePing = undefined;
    });
  }

  #stopKeepAlive(): void {
    if (this.#keepAliveTimer !== undefined) clearTimeout(this.#keepAliveTimer);
    this.#keepAliveTimer = undefined;
  }
}

/**
 * `OTA_PingRQ` 1.0.0, como el sample oficial pero con el namespace OTA de la respuesta: sin él,
 * producción contesta `Invalid version` (#95). Idempotente: no toca el estado de negocio.
 */
function pingRequest(): SessionRequest {
  const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  return {
    service: 'ping',
    action: 'OTA_PingRQ',
    payload: `<OTA_PingRQ xmlns="${OTA_PING_NAMESPACE}" TimeStamp="${timestamp}" Version="1.0.0"><EchoData>sabre-client</EchoData></OTA_PingRQ>`,
    idempotent: true,
    operation: 'ping',
  };
}

const OTA_PING_NAMESPACE = 'http://www.opentravel.org/OTA/2003/05';

/**
 * `OTA_PingRS` puede traer un error con HTTP 200 y sin fault, como `<Errors><Error Type="VER">
 * Invalid version</Error></Errors>` (producción, #95). Es un rechazo del request, así que sale
 * como `SabreGatewayError`, igual que un error de validación. Sin `Success` tampoco se da por bueno.
 */
function checkPingResponse(response: SoapResponse): void {
  const errors = asArray(response.payload.Errors)[0] as Record<string, unknown> | undefined;
  const error = asArray(errors?.Error)[0];
  if (error !== undefined) {
    const type = (error as Record<string, unknown>)['@Type'];
    const text = textOf(error)?.trim();
    throw new SabreGatewayError(`ping: OTA_PingRS with an error${text ? `: ${text}` : ''}`, {
      protocol: 'soap',
      status: response.status,
      ...(typeof type === 'string' && type !== '' && { code: type }),
      retryable: false,
      raw: response.raw,
    });
  }
  if (response.payloadName !== 'OTA_PingRS' || !('Success' in response.payload)) {
    throw new SabreGatewayError('ping: unrecognized response (without OTA_PingRS/Success)', {
      protocol: 'soap',
      status: response.status,
      retryable: false,
      raw: response.raw,
    });
  }
}

/**
 * Si Sabre llegó a responder: cualquier error del SDK salvo un fallo de red (sin status). Solo
 * eso reinicia el contador de inactividad.
 */
function reachedSabre(error: unknown): boolean {
  if (!(error instanceof SabreError)) return false;
  return !(error instanceof SabreGatewayError && error.status === undefined);
}

/** Define `[Symbol.asyncDispose]` como `close()`, si el runtime tiene el símbolo. */
export function installAsyncDispose(target: object, symbol: symbol | undefined): void {
  if (symbol === undefined) return;
  Object.defineProperty(target, symbol, {
    value(this: SabreSession): Promise<void> {
      return this.close();
    },
    configurable: true,
    writable: true,
  });
}

/** Cuerpo de `SessionCreateRQ`: 2.0.0 en el namespace de Sabre, 1.0.0 en el de OTA. */
export function sessionCreatePayload(credentials: Pick<SessionCredentials, 'version' | 'organization'>): string {
  const pos = `<POS><Source PseudoCityCode="${xmlEscape(credentials.organization)}"/></POS>`;
  return credentials.version === '2.0.0'
    ? `<SessionCreateRQ xmlns="${SWS_NAMESPACE}" Version="2.0.0">${pos}</SessionCreateRQ>`
    : `<SessionCreateRQ xmlns="${OTA_NAMESPACE}" Version="1.0.0" returnContextID="true">${pos}</SessionCreateRQ>`;
}

function usernameToken(credentials: SessionCredentials): SoapSecurity {
  const { username, password, organization, domain, clientId, clientSecret } = credentials;
  return {
    usernameToken: {
      username,
      password,
      organization,
      domain,
      ...(clientId === undefined ? {} : { clientId }),
      ...(clientSecret === undefined ? {} : { clientSecret }),
    },
  };
}

/**
 * Abre una sesión. Se reintenta solo ante `USG_*_BUSY`: `USG_RESOURCE_UNAVAILABLE` (más de 50
 * sesiones) se lanza sin reintentar.
 */
export async function openSession(transport: SoapTransport, credentials: SessionCredentials, options: OpenSessionOptions = {}): Promise<SabreSession> {
  const { keepAlive = false, ...requestOptions } = options;
  if (typeof keepAlive !== 'boolean') fail('keepAlive must be a boolean');
  const conversationId = globalThis.crypto.randomUUID();
  const request: SoapRequest = {
    service: 'sessionCreate',
    action: 'SessionCreateRQ',
    payload: sessionCreatePayload(credentials),
    cpaId: credentials.organization,
    conversationId,
    security: usernameToken(credentials),
    idempotent: false,
    readSecurityToken: true,
    operation: 'openSession',
    ...requestOptions,
  };
  const response = await transport.request(request).catch((error: unknown) => {
    throw toSessionError(error, OPEN_ERROR_KINDS);
  });

  const status = response.payload['@status'];
  if (typeof status === 'string' && status !== 'Approved') {
    throw new SabreGatewayError(`sessionCreate: SessionCreateRS with status ${status}`, {
      protocol: 'soap',
      status: response.status,
      retryable: false,
    });
  }
  if (response.securityToken === undefined) {
    throw new SabreGatewayError('sessionCreate: the response has no BinarySecurityToken', {
      protocol: 'soap',
      status: response.status,
      retryable: false,
    });
  }

  // La versión elegida queda en el log, sin credenciales.
  transport.log.emit('info', 'sabre.session.open', {
    version: credentials.version,
    pseudoCityCode: credentials.organization,
  });
  return new SabreSession({
    transport,
    pcc: credentials.organization,
    conversationId,
    token: response.securityToken,
    keepAlive,
  });
}

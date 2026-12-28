// Jerarquía de errores del SDK. Ver sabre-wiki/wiki/sdk/manejo-y-mapeo-de-errores.md.

/**
 * Marca de todos los errores del SDK. Está en el registro global de símbolos (`Symbol.for`), así que
 * dos copias del paquete comparten la misma, y no depende de la clase ni de `name` (ADR-011, Q-083).
 * No cambiarla: una copia con otra marca dejaría de reconocer los errores de las demás.
 */
const SABRE_ERROR_BRAND = Symbol.for('sabre-client.SabreError');

export interface SabreErrorOptions {
  /** Si la política de reintentos puede volver a intentar la operación. */
  retryable: boolean;
  /** Fragmento de la respuesta original sin transformar (JSON parseado o nodo XML). */
  raw?: unknown;
  cause?: unknown;
}

/**
 * Base de todos los errores del SDK.
 *
 * `raw` puede contener credenciales o datos de pasajero: no es enumerable, así que
 * no aparece en `JSON.stringify`, spreads ni serializadores de logs, pero sigue
 * accesible como `error.raw` para debugging. No lo vuelques a un logger sin sanitizar.
 */
export class SabreError extends Error {
  override name = 'SabreError';
  readonly retryable: boolean;
  declare readonly raw: unknown;

  constructor(message: string, options: SabreErrorOptions) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.retryable = options.retryable;
    Object.defineProperty(this, 'raw', {
      value: options.raw,
      enumerable: false,
      writable: false,
      configurable: false,
    });
    // Sin declararla en el tipo: es interna, y no enumerable para no salir en logs ni spreads.
    Object.defineProperty(this, SABRE_ERROR_BRAND, { value: true, enumerable: false, writable: false, configurable: false });
  }

  toJSON(): Record<string, unknown> {
    const fields: Record<string, unknown> = Object.fromEntries(Object.entries(this));
    return { ...fields, name: this.name, message: this.message };
  }
}

/**
 * Whether `error` was created by the SDK: a `SabreError` or any of its subclasses, `SabreWarning`
 * included.
 *
 * Unlike `instanceof`, it also works when the error comes from another copy of `sabre-client`: two
 * versions in `node_modules`, or a client kept across a hot reload. There, tell the classes apart by
 * `name` (`error.name === 'SabreBusinessError'`), because `instanceof` is `false`. The other copy has
 * to be 0.11.0 or later: older errors do not carry the mark.
 */
export function isSabreError(error: unknown): error is SabreError {
  return typeof error === 'object' && error !== null && (error as Record<symbol, unknown>)[SABRE_ERROR_BRAND] === true;
}

export type SabreProtocol = 'rest' | 'soap';

export interface SabreGatewayErrorOptions extends SabreErrorOptions {
  protocol: SabreProtocol;
  /** HTTP status de la respuesta, si la hubo. */
  status?: number;
  /** Código tal cual lo devuelve el gateway (`ERR.2SG.*`, `USG_*`), si viene en el body. */
  code?: string;
}

/** Error de transporte/gateway (`ERR.2SG.*` + HTTP status en REST, `USG_*` en SOAP). */
export class SabreGatewayError extends SabreError {
  override name = 'SabreGatewayError';
  readonly protocol: SabreProtocol;
  readonly status: number | undefined;
  readonly code: string | undefined;

  constructor(message: string, options: SabreGatewayErrorOptions) {
    super(message, options);
    this.protocol = options.protocol;
    this.status = options.status;
    this.code = options.code;
  }
}

/**
 * Por qué una sesión SOAP no sirve: `'limit'` (más de 50 sesiones), `'invalid'` (uso
 * concurrente de la sesión), `'expired'` (sesión vencida) o `'blocked'` (creación de sesión
 * bloqueada para el usuario).
 */
export type SabreSessionErrorKind = 'limit' | 'invalid' | 'expired' | 'blocked';

export interface SabreSessionErrorOptions extends Omit<SabreGatewayErrorOptions, 'protocol'> {
  kind: SabreSessionErrorKind;
}

/**
 * Error de la sesión SOAP de `SabreLegacy`. Se distingue con `instanceof` y `kind`, sin comparar
 * mensajes. La sesión que lo lanzó queda inutilizable: las llamadas siguientes lanzan sin red.
 */
export class SabreSessionError extends SabreGatewayError {
  override name = 'SabreSessionError';
  readonly kind: SabreSessionErrorKind;

  constructor(message: string, options: SabreSessionErrorOptions) {
    super(message, { ...options, protocol: 'soap' });
    this.kind = options.kind;
  }
}

export interface SabreOrchestrationErrorOptions extends Omit<SabreErrorOptions, 'retryable'> {
  /** `SP.PROVIDER_ERROR` o `SP.INTERNAL_ERROR`. */
  code: string;
}

/**
 * Error de servicio orquestado (`SP.*`), viaja dentro de una respuesta 200.
 * `SP.PROVIDER_ERROR` es reintentable; `SP.INTERNAL_ERROR` (y cualquier otro) no.
 */
export class SabreOrchestrationError extends SabreError {
  override name = 'SabreOrchestrationError';
  readonly code: string;

  constructor(message: string, options: SabreOrchestrationErrorOptions) {
    super(message, { ...options, retryable: options.code === 'SP.PROVIDER_ERROR' });
    this.code = options.code;
  }
}

export interface SabreServiceErrorOptions extends Omit<SabreErrorOptions, 'retryable'> {
  /** Servicio que originó el error, p. ej. `'createBooking'`. */
  service: string;
  /** Código tal cual lo documenta Sabre, sin normalizar. */
  code: string;
}

export interface SabreBusinessErrorOptions extends SabreServiceErrorOptions {
  /**
   * Solo para códigos que Sabre documenta como temporales en un servicio de lectura
   * (p. ej. `Transmission timeout` de Bargain Finder Max). Por defecto `false`.
   * La política de reintentos igual exige que la operación sea idempotente.
   */
  retryable?: boolean;
  /** Avisos que llegaron junto con el error (p. ej. `category: WARNING` de Create Booking). */
  warnings?: readonly SabreWarning[];
  /**
   * Otros errores que llegaron junto con este (p. ej. la causa real detrás de
   * `NO_ITEMS_CANCELLED` en Cancel Booking).
   */
  errors?: readonly SabreBusinessError[];
}

/**
 * Error del catálogo propio de un servicio. No es reintentable, salvo los códigos
 * temporales de servicios de lectura que se marcan con `retryable: true`.
 */
export class SabreBusinessError extends SabreError {
  override name = 'SabreBusinessError';
  readonly service: string;
  readonly code: string;
  readonly warnings: readonly SabreWarning[];
  readonly errors: readonly SabreBusinessError[];

  constructor(message: string, options: SabreBusinessErrorOptions) {
    super(message, { ...options, retryable: options.retryable ?? false });
    this.service = options.service;
    this.code = options.code;
    this.warnings = options.warnings ?? [];
    this.errors = options.errors ?? [];
  }
}

/** Por qué el SDK no sabe si una escritura llegó a hacerse (ADR-031, ADR-034). */
export type SabreUncertainOutcomeReason =
  | 'UNABLE_TO_RETRIEVE_TICKETS'
  | 'FULFILLMENT_NOT_CONFIRMED'
  | 'INTERNAL_SERVER_TIMEOUT'
  | 'DOWNLINE_SERVICE_ERROR'
  | 'PAYMENT_CARD_ISSUE'
  | 'END_TRANSACTION_PROBLEM'
  | 'NOT_COMMITTED'
  | 'TRANSPORT'
  | 'GATEWAY_5XX'
  | 'UNPARSEABLE'
  | 'ABORTED'
  /**
   * `PREVIOUS ENTRY ACTIVE` como `stl:Error` en una escritura con End Transaction
   * (`reservation.confirmAirSegments`, `reservation.removeAirSegments`): Sabre ya agotó sus
   * reintentos internos y una entrada del mismo request puede seguir en curso. Como SOAP fault es
   * `GATEWAY_5XX`.
   */
  | 'PREVIOUS_ENTRY_ACTIVE'
  /**
   * Un `UpdateReservationRQ` de ADR-034 que Sabre rechazó con `Errors`, pero con evidencia de que
   * una parte se aplicó: un `Results/UpdateResult` `SUCCESS` (`reservation.removeAirSegments` o
   * `reservation.confirmAirSegments`), o, en `removeAirSegments`, un segmento pedido que ya no
   * está en un `Reservation` que trae segmentos aéreos. Sin `IgnoreTransaction`: lo commiteado no
   * se deshace.
   *
   * También un void que anuló solo una parte, con los anulados en `tickets`: en `booking.cancel` con
   * `VOID` y en `tickets.void`, un error junto con `voidedTickets` (va en `cause`); en
   * `tickets.void`, además, menos boletos que los pedidos o un aviso `UNABLE_TO_VOID_TICKET`, sin
   * `ALLOW_PARTIAL_CANCEL`.
   */
  | 'PARTIALLY_APPLIED';

/** Un boleto que Sabre alcanzó a devolver en una respuesta incierta. */
export interface SabreUncertainTicket {
  number: string;
  ticketStatusCode?: string;
  isCommitted?: boolean;
}

export interface SabreUncertainOutcomeErrorOptions extends Omit<SabreErrorOptions, 'retryable'> {
  /**
   * Método público sin `sabre.`: `'tickets.fulfill'`, `'tickets.void'`, `'booking.cancel'`,
   * `'reservation.confirmAirSegments'` o `'reservation.removeAirSegments'`.
   */
  operation: string;
  /** Vacío (`''`) en un `tickets.void` por `tickets`: ese request no lleva localizador. */
  confirmationId: string;
  reason: SabreUncertainOutcomeReason;
  tickets?: readonly SabreUncertainTicket[];
  /** Los boletos del request, en un `tickets.void` por `tickets`. */
  requestedTickets?: readonly string[];
  warnings?: readonly SabreWarning[];
}

/**
 * La emisión, el void o el cambio de segmentos de un PNR (`reservation.confirmAirSegments`,
 * `reservation.removeAirSegments`, ADR-034) pudieron haberse hecho, o no: el SDK no lo sabe
 * (ADR-031). **No se reintenta**, ni automáticamente ni a ciegas: primero se verifica.
 *
 * - Emisión (`tickets.fulfill`): con `sabre.tickets.verify`, pasando los `tickets` de este error
 *   como `expectedTickets`.
 * - Void (`tickets.void`, o `booking.cancel` con `VOID`): con `sabre.booking.get`, por el
 *   `ticketStatusCode` de `flightTickets` (`TV` es anulado). No con `tickets.verify`, que responde si se emitió.
 * - `reservation.*`: no hay boletos que verificar. Se cierra la sesión y se relee el PNR
 *   (`sabre.booking.get` o `GetReservationRQ`) en una sesión nueva.
 *
 * Además, según `reason`:
 *
 * - Con `reason: 'NOT_COMMITTED'`, `tickets` trae siempre los boletos que Sabre devolvió con
 *   `isCommitted: false`: **esos boletos están emitidos**, aunque todavía no aparezcan en el PNR.
 *   No se vuelve a emitir.
 * - Con `reason: 'ABORTED'`, el `signal` se abortó con el request ya mandado; su motivo va en
 *   `cause` (el `AbortError`, el `TimeoutError` de `AbortSignal.timeout` o uno propio). Es
 *   la única excepción a que un abort se propague tal cual (ADR-011).
 */
export class SabreUncertainOutcomeError extends SabreError {
  override name = 'SabreUncertainOutcomeError';
  readonly operation: string;
  /** Vacío (`''`) en un `tickets.void` por `tickets`: ese request no lleva localizador. */
  readonly confirmationId: string;
  readonly reason: SabreUncertainOutcomeReason;
  /** Los boletos que Sabre alcanzó a devolver. */
  readonly tickets: readonly SabreUncertainTicket[];
  /** Los boletos pedidos, solo en un `tickets.void` por `tickets`: son los que hay que verificar. */
  readonly requestedTickets?: readonly string[];
  readonly warnings: readonly SabreWarning[];

  constructor(message: string, options: SabreUncertainOutcomeErrorOptions) {
    super(message, { ...options, retryable: false });
    this.operation = options.operation;
    this.confirmationId = options.confirmationId;
    this.reason = options.reason;
    this.tickets = options.tickets ?? [];
    if (options.requestedTickets !== undefined) this.requestedTickets = options.requestedTickets;
    this.warnings = options.warnings ?? [];
  }
}

/**
 * Advertencia de un servicio (p. ej. `category: WARNING` de Create Booking, soft errors
 * de End Transaction): no es un fallo fatal. Nunca se reintenta automáticamente.
 */
export class SabreWarning extends SabreError {
  override name = 'SabreWarning';
  readonly service: string;
  readonly code: string;

  constructor(message: string, options: SabreServiceErrorOptions) {
    super(message, { ...options, retryable: false });
    this.service = options.service;
    this.code = options.code;
  }
}

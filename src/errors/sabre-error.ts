// Jerarquía de errores del SDK. Ver ADR-011.

/**
 * Marca de todos los errores del SDK. Está en el registro global de símbolos (`Symbol.for`), así que
 * dos copias del paquete comparten la misma, y no depende de la clase ni de `name` (ADR-011, Q-083).
 * No cambiarla: una copia con otra marca dejaría de reconocer los errores de las demás.
 */
const SABRE_ERROR_BRAND = Symbol.for('sabre-client.SabreError');

export interface SabreErrorOptions {
  /** Whether the retry policy may attempt the operation again. */
  retryable: boolean;
  /** Fragment of the original response, untransformed (parsed JSON or XML node). */
  raw?: unknown;
  cause?: unknown;
}

/**
 * Base of every SDK error.
 *
 * `raw` can contain credentials or passenger data: it is not enumerable, so it does not show up in
 * `JSON.stringify`, spreads or log serializers, but it is still available as `error.raw` for
 * debugging. Do not dump it to a logger without sanitizing it.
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
  /** HTTP status of the response, if there was one. */
  status?: number;
  /** Code exactly as the gateway returns it (`ERR.2SG.*`, `USG_*`), if it comes in the body. */
  code?: string;
}

/** Transport/gateway error (`ERR.2SG.*` + HTTP status in REST, `USG_*` in SOAP). */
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
 * Why a SOAP session cannot be used: `'limit'` (more than 50 sessions), `'invalid'` (concurrent use
 * of the session), `'expired'` (expired session) or `'blocked'` (session creation blocked for the
 * user).
 */
export type SabreSessionErrorKind = 'limit' | 'invalid' | 'expired' | 'blocked';

export interface SabreSessionErrorOptions extends Omit<SabreGatewayErrorOptions, 'protocol'> {
  kind: SabreSessionErrorKind;
}

/**
 * Error of the SOAP session of `SabreLegacy`. Tell it apart with `instanceof` and `kind`, without
 * comparing messages. The session that threw it becomes unusable: later calls throw without
 * reaching the network.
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
  /** `SP.PROVIDER_ERROR` or `SP.INTERNAL_ERROR`. */
  code: string;
}

/**
 * Error of an orchestrated service (`SP.*`); it travels inside a 200 response. `SP.PROVIDER_ERROR`
 * is retryable; `SP.INTERNAL_ERROR` (and any other) is not.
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
  /** Service that caused the error, e.g. `'createBooking'`. */
  service: string;
  /** Code exactly as Sabre documents it, not normalized. */
  code: string;
}

export interface SabreBusinessErrorOptions extends SabreServiceErrorOptions {
  /**
   * Only for codes that Sabre documents as temporary in a read service (e.g. `Transmission timeout`
   * of Bargain Finder Max). Default: `false`. The retry policy still requires the operation to be
   * idempotent.
   */
  retryable?: boolean;
  /** Warnings that came along with the error (e.g. `category: WARNING` of Create Booking). */
  warnings?: readonly SabreWarning[];
  /**
   * Other errors that came along with this one (e.g. the real cause behind `NO_ITEMS_CANCELLED` in
   * Cancel Booking).
   */
  errors?: readonly SabreBusinessError[];
}

/**
 * Error from a service's own catalog. It is not retryable, except for the temporary codes of read
 * services, which are marked with `retryable: true`.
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

/** Why the SDK does not know whether a write was carried out (ADR-031, ADR-034). */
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
   * `PREVIOUS ENTRY ACTIVE` as `stl:Error` in a write with End Transaction
   * (`reservation.confirmAirSegments`, `reservation.removeAirSegments`): Sabre already used up its
   * internal retries, and an entry of the same request may still be running. As a SOAP fault it is
   * `GATEWAY_5XX`.
   */
  | 'PREVIOUS_ENTRY_ACTIVE'
  /**
   * An `UpdateReservationRQ` of ADR-034 that Sabre rejected with `Errors`, but with evidence that
   * part of it was applied: a `Results/UpdateResult` `SUCCESS` (`reservation.removeAirSegments` or
   * `reservation.confirmAirSegments`), or, in `removeAirSegments`, a requested segment that is no
   * longer in a `Reservation` that contains air segments. Without `IgnoreTransaction`: what was
   * committed is not undone.
   *
   * Also a void that voided only some of the tickets, with those in `tickets`: in `booking.cancel`
   * with `VOID` and in `tickets.void`, an error together with `voidedTickets` (it goes in `cause`); in
   * `tickets.void`, also fewer tickets than requested or an `UNABLE_TO_VOID_TICKET` warning, without
   * `ALLOW_PARTIAL_CANCEL`.
   */
  | 'PARTIALLY_APPLIED';

/** A ticket that Sabre did return in an uncertain response. */
export interface SabreUncertainTicket {
  number: string;
  ticketStatusCode?: string;
  isCommitted?: boolean;
}

export interface SabreUncertainOutcomeErrorOptions extends Omit<SabreErrorOptions, 'retryable'> {
  /**
   * Public method without `sabre.`: `'tickets.fulfill'`, `'tickets.void'`, `'booking.cancel'`,
   * `'reservation.confirmAirSegments'` or `'reservation.removeAirSegments'`.
   */
  operation: string;
  /** Empty (`''`) in a `tickets.void` by `tickets`: that request carries no locator. */
  confirmationId: string;
  reason: SabreUncertainOutcomeReason;
  tickets?: readonly SabreUncertainTicket[];
  /** The tickets of the request, in a `tickets.void` by `tickets`. */
  requestedTickets?: readonly string[];
  warnings?: readonly SabreWarning[];
}

/**
 * The issuance, the void or the change to a PNR's segments (`reservation.confirmAirSegments`,
 * `reservation.removeAirSegments`, ADR-034) may or may not have happened: the SDK does not know
 * (ADR-031). **It is not retried**, neither automatically nor blindly: verify first.
 *
 * - Issuance (`tickets.fulfill`): with `sabre.tickets.verify`, passing the `tickets` of this error
 *   as `expectedTickets`.
 * - Void (`tickets.void`, or `booking.cancel` with `VOID`): with `sabre.booking.get`, by the
 *   `ticketStatusCode` of `flightTickets` (`TV` means voided). Not with `tickets.verify`, which
 *   answers whether the ticket was issued.
 * - `reservation.*`: there are no tickets to verify. Close the session and read the PNR again
 *   (`sabre.booking.get` or `GetReservationRQ`) in a new session.
 *
 * Also, depending on `reason`:
 *
 * - With `reason: 'NOT_COMMITTED'`, `tickets` always has the tickets that Sabre returned with
 *   `isCommitted: false`: **those tickets are issued**, even if they do not show up in the PNR yet.
 *   Do not issue them again.
 * - With `reason: 'ABORTED'`, the `signal` was aborted after the request was sent; its reason goes
 *   in `cause` (the `AbortError`, the `TimeoutError` of `AbortSignal.timeout` or one of your own).
 *   It is the only exception to an abort being propagated as is (ADR-011).
 */
export class SabreUncertainOutcomeError extends SabreError {
  override name = 'SabreUncertainOutcomeError';
  readonly operation: string;
  /** Empty (`''`) in a `tickets.void` by `tickets`: that request carries no locator. */
  readonly confirmationId: string;
  readonly reason: SabreUncertainOutcomeReason;
  /** The tickets that Sabre did return. */
  readonly tickets: readonly SabreUncertainTicket[];
  /** The requested tickets, only in a `tickets.void` by `tickets`: they are the ones to verify. */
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
 * Warning from a service (e.g. `category: WARNING` of Create Booking, soft errors of End
 * Transaction): it is not a fatal failure. It is never retried automatically.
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

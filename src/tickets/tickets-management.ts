// Módulo de dominio `sabre.tickets`: emisión, verificación y void (ADR-019, ADR-031).
import type { RestTransport } from '../http/rest-transport.js';
import { type FulfillTicketsOptions, type FulfillTicketsRequest, type FulfillTicketsResponse, fulfillTickets } from './fulfill-tickets.js';
import { type VerifyTicketsOptions, type VerifyTicketsRequest, type VerifyTicketsResponse, verifyTickets } from './verify-tickets.js';
import { voidTickets, type VoidTicketsOptions, type VoidTicketsRequest, type VoidTicketsResponse } from './void-tickets.js';

export class TicketsManagement {
  readonly #transport: RestTransport;

  /** @internal Lo construye el cliente `Sabre`. */
  constructor(transport: RestTransport) {
    this.#transport = transport;
  }

  /**
   * Fulfill Flight Tickets: issues the tickets (and EMDs) of a booking with its stored PQ. **It
   * moves money and is never retried**, neither on a transport failure nor on an error that Sabre
   * marks as temporary (ADR-031). Passing `retry.maxRetries` other than 0 throws `TypeError`
   * without reaching the network.
   *
   * The SDK sends `acceptPriceChanges: false` and `priceQuoteExpirationMethod: 'Quit'` unless other
   * values are passed: an automatic issuance does not pay a price that nobody saw.
   *
   * Outcomes:
   * - **Issued** (`status: 'issued'`): there are tickets, none of them with `isCommitted: false`, and
   *   nothing is reported as missing. `isCommitted` may not come outside ATPCO (e.g. NDC).
   * - **Partial** (`status: 'partial'`): there are issued tickets and something is missing
   *   (`PARTIAL_FULFILLMENT` or an error along with tickets). **It is not a complete issuance**:
   *   some passengers have no ticket. Store the issued ones and verify before completing it.
   * - **Not issued**: throws `SabreBusinessError` (e.g. `PRICE_MISMATCH`, `BOOKING_FULFILLED`) or
   *   `SabreGatewayError` (400, 401, 403, 429), with `retryable: false`.
   * - **Uncertain**: throws `SabreUncertainOutcomeError`. Check with `verify`, passing its
   *   `tickets` as `expectedTickets`, before considering a retry. It includes any other gateway 4xx
   *   (e.g. 404, 408, 409 or 499), with `reason: 'UNPARSEABLE'` and the `SabreGatewayError` in
   *   `cause`.
   *
   * `BOOKING_FULFILLED` means that the booking already has tickets, **not** that they come from
   * this issuance: check with `verify`. Configuration errors of the PCC (commission, printer,
   * Secure Flight) come as `DOWNLINE_SERVICE_ERROR` and are currently treated as uncertain (CERT,
   * 2026-11-12).
   */
  fulfill(request: FulfillTicketsRequest, options?: FulfillTicketsOptions): Promise<FulfillTicketsResponse> {
    return fulfillTickets(this.#transport, request, options);
  }

  /**
   * Was it issued? Reads the booking with Get Booking and returns `issued`, `notCommitted` or
   * `notFound`, by the `ticketStatusCode` of each ticket. It never issues. A `notFound` does not
   * prove that nothing was issued: see `VerifyTicketsResponse`.
   */
  verify(request: VerifyTicketsRequest, options?: VerifyTicketsOptions): Promise<VerifyTicketsResponse> {
    return verifyTickets(this.#transport, request, options);
  }

  /**
   * Void Flight Tickets: voids tickets **without cancelling the booking**, to reissue on the same
   * PNR. It takes `tickets` (1 to 12 without repeats, from the same booking) or `confirmationId`
   * (all of those in the booking), never both. To void and cancel in one call, use
   * `sabre.booking.cancel` with `flightTicketOperation: 'VOID'`.
   *
   * **It is irreversible and never retried** (ADR-031). If one ticket of the list fails, the
   * previous ones may already be voided even if the response has an error: check also after a
   * `SabreBusinessError`. Passing `retry.maxRetries` other than 0 throws `TypeError` without
   * reaching the network.
   *
   * Outcomes:
   * - **Voided**: returns `voidedTickets` and `status`. `voided` is everything that was requested;
   *   `partial`, only with `ALLOW_PARTIAL_CANCEL`, means that at least one is missing. Sabre may
   *   report it in `warnings` as `UNABLE_TO_VOID_TICKET`, or not: compare your list with
   *   `voidedTickets`. By `confirmationId`, `voided` with other warnings does not confirm that none
   *   is missing.
   * - **Rejected**, nothing was voided: `SabreGatewayError` (400, 401, 403, 429, with
   *   `retryable: false`), or `SabreBusinessError` with a 200 without `voidedTickets`, only if
   *   Sabre says that it did nothing (`NO_TICKETS_VOIDED`, which it sends as a warning; the cause
   *   goes in `errors`), if everything it returns, warnings included (except
   *   `CLOSE_SESSION_WARNING`), is in category `BAD_REQUEST` or `RESOURCE_NOT_FOUND`, or if it is
   *   `UNABLE_TO_VOID_TICKET` and you requested **a single ticket** by number. Never if it has
   *   anything unreadable. If the token fails and the void was never sent, the original error is
   *   thrown.
   * - **Uncertain**: throws `SabreUncertainOutcomeError` with `operation: 'tickets.void'`. It
   *   happens with a network failure, any HTTP `>= 500`, any other 4xx (e.g. 404, 408, 409 or 499,
   *   with `reason: 'UNPARSEABLE'`), an unreadable or truncated body, an abort or a timeout after
   *   the request was sent, and with these 200 responses:
   *   - `END_TRANSACTION_PROBLEM` or `INTERNAL_SERVER_TIMEOUT`, with that `reason`, even if they
   *     come as a warning;
   *   - `PARTIALLY_APPLIED`: an error along with `voidedTickets`, or, without
   *     `ALLOW_PARTIAL_CANCEL`, fewer tickets than requested or an `UNABLE_TO_VOID_TICKET` warning.
   *     Its `tickets` are the ones that Sabre reported as voided;
   *   - `DOWNLINE_SERVICE_ERROR` without `voidedTickets`, with that `reason`;
   *   - `UNPARSEABLE`: any other 200 without `voidedTickets` that is not a rejection. It includes
   *     an `UNABLE_TO_VOID_TICKET` when there could be more than one ticket.
   *
   *   `SYSTEM_SLOW_DOWN` is always uncertain, even if it comes as a warning or with
   *   `NO_TICKETS_VOIDED`: `PARTIALLY_APPLIED` with `voidedTickets`, and `UNPARSEABLE` without
   *   them.
   *
   *   The `SabreBusinessError` goes in `cause`, if there is one. By `tickets`, its `confirmationId`
   *   is `''` and the requested tickets go in `requestedTickets`.
   *
   * To check, read the booking with `sabre.booking.get` and look at the `ticketStatusCode` of each
   * ticket: `TV` means voided. `verify` does not work here: it answers whether the ticket was
   * issued. `isTicketed` is still `true` after the void (CERT).
   *
   * It does not void NDC tickets. The PCC needs AUTO-END and AUTO-ER inactive.
   */
  void(request: VoidTicketsRequest, options?: VoidTicketsOptions): Promise<VoidTicketsResponse> {
    return voidTickets(this.#transport, request, options);
  }
}

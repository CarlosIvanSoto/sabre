// Módulo de dominio `sabre.booking` (Booking Management API).
// Ver ADR-004.
import type { RestTransport } from '../http/rest-transport.js';
import { cancelBooking, type CancelBookingOptions, type CancelBookingRequest, type CancelBookingResponse } from './cancel-booking.js';
import type { CreateBookingRequest } from './create-booking-request.js';
import { createBooking, type CreateBookingOptions, type CreateBookingResponse } from './create-booking.js';
import { getBooking, type GetBookingOptions, type GetBookingRequest, type GetBookingResponse } from './get-booking.js';

export class BookingManagement {
  readonly #transport: RestTransport;

  /** @internal Lo construye el cliente `Sabre`. */
  constructor(transport: RestTransport) {
    this.#transport = transport;
  }

  /**
   * Create Booking: creates the booking. For a BFM/Revalidate itinerary, build `flightDetails` with
   * `buildBookingFlightDetails`.
   *
   * It is never retried automatically. If the booking is created with warnings or non-fatal errors,
   * it does not throw: it returns them in `warnings` and `errors`. If it is not created, it throws
   * `SabreBusinessError`. With `agency.ticketingPolicy: 'FUTURE_TICKETING'` and without
   * `agency.futureTicketingPolicy`, it throws `TypeError` without calling the network: Sabre is
   * certain to reject it. The same goes for a seat whose `travelerIndex` is not in `travelers`. A
   * seat with a price in Get Seats (see `buildBookingFlightDetails`) only emits
   * `sabre.booking.seat.priced` at `warn`.
   */
  create(request: CreateBookingRequest, options?: CreateBookingOptions): Promise<CreateBookingResponse> {
    return createBooking(this.#transport, request, options);
  }

  /**
   * Get Booking: reads the booking by `confirmationId`. The `Booking` is at the top level of the
   * response, unlike in `create`. Use `returnOnly` to request only the sections you need: it also
   * makes the response faster.
   *
   * If the booking exists, it does not throw: warnings and partial errors go in `warnings` and
   * `errors`. If it does not exist or could not be read (e.g. `BOOKING_NOT_FOUND`), it throws
   * `SabreBusinessError`. It is a read: it is retried on transient failures.
   */
  get(request: GetBookingRequest, options?: GetBookingOptions): Promise<GetBookingResponse> {
    return getBooking(this.#transport, request, options);
  }

  /**
   * Cancel Booking: cancels the whole booking (`cancelAll: true`) or by `itemId` (e.g. the
   * `flights[].itemId` of `get`). Before sending, it validates the combinations that Sabre rejects
   * and, if it finds one, throws `TypeError` without calling the network.
   *
   * It is never retried automatically. It throws `SabreBusinessError` if something failed or if
   * Sabre answers `NO_ITEMS_CANCELLED` (nothing was cancelled), even if it comes as a warning. With
   * `END_TRANSACTION_PROBLEM` in `warnings`, the confirmation was left pending: check with `get`.
   *
   * **Void** (`flightTicketOperation: 'VOID'`, ADR-031): voids the tickets and is **irreversible**.
   * With `cancelAll` and `HALT_ON_ERROR`, a single call voids and cancels the booking;
   * `voidedTickets` has the voided numbers (CERT, 2026-11-13). A network failure, a 5xx, a gateway
   * 4xx other than 400, 401, 403 or 429 (`UNPARSEABLE`), an unreadable or truncated body, an abort
   * or a timeout after the request was sent, `END_TRANSACTION_PROBLEM` or `INTERNAL_SERVER_TIMEOUT`
   * (alone or with another error, which goes in `cause`), an error along with `voidedTickets`
   * (`PARTIALLY_APPLIED`, with the voided ones in `tickets`) or a 200 without `voidedTickets` that
   * is not a rejection (`DOWNLINE_SERVICE_ERROR` or `UNPARSEABLE`) throw
   * `SabreUncertainOutcomeError`: it is unknown whether anything was voided, or whether everything
   * was. Without `voidedTickets`, it is a rejection (`SabreBusinessError`) only if Sabre says that
   * it did nothing (`NO_ITEMS_CANCELLED`, `NO_TICKETS_VOIDED`) or if everything it returns,
   * warnings included (except `CLOSE_SESSION_WARNING`), is in category `BAD_REQUEST` or
   * `RESOURCE_NOT_FOUND`; never if there is anything unreadable in `errors` or in `voidedTickets`.
   * `SYSTEM_SLOW_DOWN` is always uncertain, and so is `UNABLE_TO_VOID_TICKET` on its own. If the
   * token fails and the void was never sent, the original error is thrown. A 400, 401, 403 or 429
   * throws `SabreGatewayError` with `retryable: false`. Check with `get` before retrying: in
   * `flightTickets`, a voided ticket has `ticketStatusCode: 'TV'`. `sabre.tickets.verify` does not
   * work here: it answers whether the ticket was issued.
   *
   * `VOID` on a booking without tickets throws `NO_ITEMS_CANCELLED` with `UNABLE_TO_VOID_TICKET`
   * and **cancels nothing**: for a booking with no issued tickets, cancel without `VOID`.
   */
  cancel(request: CancelBookingRequest, options?: CancelBookingOptions): Promise<CancelBookingResponse> {
    return cancelBooking(this.#transport, request, options);
  }
}

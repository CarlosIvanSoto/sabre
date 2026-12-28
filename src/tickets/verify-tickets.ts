// `sabre.tickets.verify`: ¿se emitió? Lo lee de Get Booking (ADR-031, sección 5). Nunca reemite.
import type { BookingFlightTicket } from '../booking/booking-types.js';
import { isObject, nonEmpty } from '../booking/booking-errors.js';
import { type GetBookingOptions, getBooking } from '../booking/get-booking.js';
import type { RestTransport } from '../http/rest-transport.js';

/** Estados de un boleto vigente: emitido ATPCO (`TE`), EMD (`ME`) o NDC (`TO`). */
const LIVE_STATUS = new Set(['TE', 'ME', 'TO']);

export interface VerifyTicketsRequest {
  confirmationId: string;
  /** Issuing PCC, if the tickets were issued with `targetPcc`. */
  targetPcc?: string;
  /** Numbers that the booking already had before issuing: they do not count as new. */
  knownTickets?: readonly string[];
  /**
   * Numbers that are expected, e.g. the `tickets` of a `SabreUncertainOutcomeError`. If they are
   * not in the PNR, the result is `notCommitted`, not `notFound`: **those tickets exist** and must
   * not be issued again.
   */
  expectedTickets?: readonly string[];
}

/** The raw callbacks receive `operation: 'booking.get'`: it is the Get Booking that runs. */
export type VerifyTicketsOptions = GetBookingOptions;

/** A live ticket of the booking (issued and not voided), as Get Booking returns it. */
export interface VerifiedTicket {
  number: string;
  ticketStatusCode?: string;
  ticketStatusName?: string;
  date?: string;
  ticketingPcc?: string;
}

/**
 * What `tickets.verify` found in the booking. It looks at the `ticketStatusCode` of each ticket: `TE`,
 * `ME` and `TO` are live; a voided one (`TV`) does not count.
 *
 * - `issued`: every one of the `expectedTickets` is live in the PNR or, if none were passed, there are
 *   new live tickets. `tickets` has only the new ones (outside `knownTickets`).
 * - `notCommitted`: at least one of the `expectedTickets` is not live in the PNR (a ghost ticket);
 *   `missing` has their numbers, and `tickets`, the new live ones that are there. **The missing tickets
 *   are issued: do not issue them again.** An expected ticket that was voided is also in `missing`.
 * - `notFound`: no new live ticket, and no `expectedTickets` were passed. **It does not prove that
 *   nothing was issued**: saving to the PNR can take a while. Wait and verify again, and in production
 *   also check `session.reporting.dailySalesSummary`, by `pnrLocator`, before retrying. In CERT that
 *   report does not always have data.
 */
export type VerifyTicketsResponse =
  | { status: 'issued'; tickets: VerifiedTicket[]; checkedAt: string }
  | { status: 'notCommitted'; tickets: VerifiedTicket[]; missing: string[]; checkedAt: string }
  | { status: 'notFound'; checkedAt: string };

/**
 * Lee la reserva con Get Booking (lectura idempotente, con reintento) y mira el
 * `ticketStatusCode` de `flightTickets[]`, **no `isTicketed`**, que sigue en `true` después de un
 * void (CERT, 2026-11-12). Un boleto anulado (`TV`) no cuenta.
 *
 * - `issued`: hay boletos vigentes nuevos (fuera de `knownTickets`), y están todos los
 *   `expectedTickets`.
 * - `notCommitted`: faltan `expectedTickets` en el PNR (*ghost ticket*). Están emitidos: no se
 *   vuelve a emitir.
 * - `notFound`: ningún boleto vigente nuevo. **No prueba que no se haya emitido**: el guardado en
 *   el PNR puede tardar. Espera y verifica otra vez, y en producción revisa también el DQB
 *   (`session.reporting.dailySalesSummary`, por `pnrLocator`) antes de reintentar. En CERT el DQB
 *   no siempre tiene datos.
 */
export async function verifyTickets(
  transport: RestTransport,
  request: VerifyTicketsRequest,
  options: VerifyTicketsOptions = {},
  now: () => Date = () => new Date(),
): Promise<VerifyTicketsResponse> {
  if (!isObject(request) || !nonEmpty(request.confirmationId)) {
    throw new TypeError('sabre-client: tickets.verify expects { confirmationId: string, ... }');
  }
  for (const key of ['knownTickets', 'expectedTickets'] as const) {
    const list = request[key];
    if (list !== undefined && (!Array.isArray(list) || !list.every(nonEmpty))) {
      throw new TypeError(`sabre-client: tickets.verify expects ${key} to be a list of ticket numbers`);
    }
  }
  const booking = await getBooking(
    transport,
    { confirmationId: request.confirmationId, ...(request.targetPcc === undefined ? {} : { targetPcc: request.targetPcc }) },
    options,
  );
  const checkedAt = now().toISOString();
  const known = new Set(request.knownTickets ?? []);
  const live = (booking.flightTickets ?? []).filter(isLive).map(toVerified);
  const fresh = live.filter((ticket) => !known.has(ticket.number));
  const expected = request.expectedTickets ?? [];
  const missing = expected.filter((number) => !live.some((ticket) => ticket.number === number));

  if (missing.length > 0) return { status: 'notCommitted', tickets: fresh, missing, checkedAt };
  if (fresh.length > 0 || expected.length > 0) return { status: 'issued', tickets: fresh, checkedAt };
  return { status: 'notFound', checkedAt };
}

function isLive(ticket: BookingFlightTicket): boolean {
  return isObject(ticket) && nonEmpty(ticket.number) && ticket.ticketStatusCode !== undefined && LIVE_STATUS.has(ticket.ticketStatusCode);
}

function toVerified(ticket: BookingFlightTicket): VerifiedTicket {
  return {
    number: ticket.number,
    ...(ticket.ticketStatusCode === undefined ? {} : { ticketStatusCode: ticket.ticketStatusCode }),
    ...(ticket.ticketStatusName === undefined ? {} : { ticketStatusName: ticket.ticketStatusName }),
    ...(ticket.date === undefined ? {} : { date: ticket.date }),
    ...(ticket.ticketingPcc === undefined ? {} : { ticketingPcc: ticket.ticketingPcc }),
  };
}

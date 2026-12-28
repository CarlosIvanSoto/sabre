// La parte REST del fake de `sabre-client/testing` (F3.1, #242): token, Create, Get y Cancel
// Booking, Fulfill y Void Flight Tickets, con los desenlaces de ADR-031. La búsqueda, la
// revalidación y los asientos están en shopping-fake.ts. Lo usa `createQueueFake`: el
// mismo `fetch` atiende SOAP y REST, y comparte el reloj y el registro de llamadas.
import type { FlightToBook } from '../booking/create-booking-request.js';
import type { SabreUncertainOutcomeReason } from '../errors/index.js';
import { createShoppingHandler, FAKE_AIRLINE, fakeArrival, fakeFare, type FakeFlight, type ShoppingFakeCommand } from './shopping-fake.js';

/** A ticket seeded in the fake or issued by it. */
export interface QueueFakeTicket {
  number: string;
  /** `TE` live (default) or `TV` voided. */
  ticketStatusCode?: 'TE' | 'TV';
  /** `YYYY-MM-DD`. Default: the day of `now()`. */
  date?: string;
}

/** A booking seeded for Get, Cancel and Fulfill without going through Create. */
export interface QueueFakeBooking {
  /**
   * How many flights it has, without a route or a date. Default: 1. Those of `booking.create` are
   * the ones in the request.
   */
  flights?: number;
  tickets?: readonly QueueFakeTicket[];
}

/** The PCC configuration rejections seen in CERT (2026-11-12), as `DOWNLINE_SERVICE_ERROR`. */
export type QueueFakeDownlineCause = 'INVALID_TICKET_STOCK' | 'COMMISSION_REQUIRED' | 'HARDCOPY_PRINTER' | 'SECURE_FLIGHT';

/**
 * The outcome of the next `tickets.fulfill`. If not forced, it issues one `TE` ticket per passenger
 * (one per booking in the fake), or answers `BOOKING_FULFILLED` if the booking already has live
 * tickets.
 */
export type QueueFakeFulfillOutcome =
  | 'issued'
  /** Issues the tickets and warns with `PARTIAL_FULFILLMENT`. */
  | 'partial'
  /**
   * Forces an uncertain outcome. `issued` tells whether the booking really ends up issued, to test the
   * verification. Default: yes with `UNABLE_TO_RETRIEVE_TICKETS`, `INTERNAL_SERVER_TIMEOUT`,
   * `NOT_COMMITTED` (the ticket exists but does not appear in the PNR), `TRANSPORT`, `GATEWAY_5XX`,
   * `UNPARSEABLE` and `ABORTED`; no with `FULFILLMENT_NOT_CONFIRMED`, `DOWNLINE_SERVICE_ERROR` and
   * `PAYMENT_CARD_ISSUE`.
   */
  | { uncertain: Exclude<SabreUncertainOutcomeReason, 'END_TRANSACTION_PROBLEM'>; issued?: boolean }
  /** A `DOWNLINE_SERVICE_ERROR` from CERT, with its real text. It does not issue. */
  | { downline: QueueFakeDownlineCause }
  /** An error from the Fulfill catalog that does not issue (e.g. `PRICE_MISMATCH`). */
  | { error: string; description?: string };

/** The outcome of the next `booking.cancel` with `VOID` or `tickets.void` that has tickets to void. */
export type QueueFakeVoidOutcome =
  | 'voided'
  /**
   * Forces an uncertain outcome. `voided` tells whether the void was really carried out; default: yes.
   * `UNPARSEABLE` answers HTML. A 200 with `{}` or with only warnings, or an error like
   * `SYSTEM_SLOW_DOWN`, cannot be forced, but they give the same class and the same `reason`.
   */
  | {
      uncertain: 'END_TRANSACTION_PROBLEM' | 'INTERNAL_SERVER_TIMEOUT' | 'DOWNLINE_SERVICE_ERROR' | 'TRANSPORT' | 'GATEWAY_5XX' | 'UNPARSEABLE' | 'ABORTED';
      voided?: boolean;
    }
  /**
   * Voids the first live ticket (in `tickets.void` by `tickets`, the first one in the request), does
   * not cancel the booking and answers an error together with `voidedTickets`. It needs two or more
   * tickets to void and does not go with `errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL'`, with which that
   * error would be a warning: if this is not met, the fake answers a 400 `NOT_SIMULATED` that explains
   * it (`SabreGatewayError`), voids nothing and leaves the outcome in the list.
   */
  | { uncertain: 'PARTIALLY_APPLIED' };

/** Forced outcomes, in order: each call consumes the first one left. */
export interface QueueFakeTicketing {
  fulfill?: readonly QueueFakeFulfillOutcome[];
  void?: readonly QueueFakeVoidOutcome[];
}

/** What {@link QueueFakeTicketingControl.next} takes: one outcome, or several in order. */
export interface QueueFakeNextOutcomes {
  /** For the next `tickets.fulfill`. */
  fulfill?: QueueFakeFulfillOutcome | readonly QueueFakeFulfillOutcome[];
  /** For the next void: `tickets.void` and `booking.cancel` with `VOID` share the list. */
  void?: QueueFakeVoidOutcome | readonly QueueFakeVoidOutcome[];
}

/** Chooses ticketing outcomes on a fake that is already running. */
export interface QueueFakeTicketingControl {
  /**
   * Forces the next outcomes without creating the fake again. They go **before** the ones still
   * pending from `ticketing` or from an earlier `next`, which stay in the list in their order.
   * An invalid outcome throws a `TypeError` and changes nothing.
   */
  next(outcomes: QueueFakeNextOutcomes): void;
}

/** Lo que la parte REST registra en `calls`. */
export type BookingFakeCommand = 'token' | 'createBooking' | 'getBooking' | 'cancelBooking' | 'fulfill' | 'voidTickets' | ShoppingFakeCommand;

interface Ticket {
  number: string;
  ticketStatusCode: 'TE' | 'TV';
  date: string;
  /** Por pasajero. */
  total: string;
  /** `false`: emitido pero sin guardar en el PNR (*ghost ticket*); Get Booking no lo muestra. */
  committed: boolean;
}

interface Booking {
  flights: FakeFlight[];
  tickets: Ticket[];
}

/** El total de un boleto cuando los vuelos de la reserva no son los de la búsqueda del fake. */
const DEFAULT_TOTAL = '100.00';
const LOCATOR = /^[A-Z0-9]{6}$/;
const FULFILL_REASONS = new Set<string>([
  'UNABLE_TO_RETRIEVE_TICKETS',
  'FULFILLMENT_NOT_CONFIRMED',
  'INTERNAL_SERVER_TIMEOUT',
  'DOWNLINE_SERVICE_ERROR',
  'PAYMENT_CARD_ISSUE',
  'NOT_COMMITTED',
  'TRANSPORT',
  'GATEWAY_5XX',
  'UNPARSEABLE',
  'ABORTED',
]);
const ISSUES_BY_DEFAULT = new Set([
  'UNABLE_TO_RETRIEVE_TICKETS',
  'INTERNAL_SERVER_TIMEOUT',
  'NOT_COMMITTED',
  'TRANSPORT',
  'GATEWAY_5XX',
  'UNPARSEABLE',
  'ABORTED',
]);
const VOID_REASONS = new Set<string>([
  'END_TRANSACTION_PROBLEM',
  'INTERNAL_SERVER_TIMEOUT',
  'DOWNLINE_SERVICE_ERROR',
  'TRANSPORT',
  'GATEWAY_5XX',
  'UNPARSEABLE',
  'ABORTED',
  'PARTIALLY_APPLIED',
]);
const DOWNLINE_TEXT: Readonly<Record<QueueFakeDownlineCause, string>> = {
  INVALID_TICKET_STOCK: 'The AirTicketRQ service returned an error: (DesignatePrinterLLSRQ: INVALID TICKET STOCK-0096).',
  COMMISSION_REQUIRED:
    'The AirTicketRQ service returned an error: (AirTicketLLS failed for /Ticketing[1] with Cause: AirTicketLLSRQ: COMMISSION REQUIRED-0260, TicketingDocumentServicesRQ: No new tickets have been issued).',
  HARDCOPY_PRINTER:
    'The AirTicketRQ service returned an error: (AirTicketLLS failed for /Ticketing[1] with Cause: AirTicketLLSRQ: ASSIGN HARDCOPY PRINTER FOR ETR DOCUMENTS-USE PTR/-0052, TicketingDocumentServicesRQ: No new tickets have been issued).',
  SECURE_FLIGHT:
    'The AirTicketRQ service returned an error: (AirTicketLLS failed for /Ticketing[1] with Cause: AirTicketLLSRQ: PASSENGER SECURITY DATA REQUIRED PLEASE UPDATE AND RETRY-1829, TicketingDocumentServicesRQ: No new tickets have been issued).',
};
const UNCERTAIN_TEXT: Readonly<Record<string, [category: string, description: string]>> = {
  UNABLE_TO_RETRIEVE_TICKETS: [
    'APPLICATION_ERROR',
    'Tickets might have been issued successfully but application could not retrieve them. Verify booking details and/or audit trail reports (DQB).',
  ],
  FULFILLMENT_NOT_CONFIRMED: ['WARNING', 'The fulfillment operation cannot be confirmed. No new tickets were found in the booking.'],
  INTERNAL_SERVER_TIMEOUT: [
    'APPLICATION_ERROR',
    'The downline ticketing service exceeded its processing time and the request timed out. Please retry the fulfillment attempt.',
  ],
  DOWNLINE_SERVICE_ERROR: ['APPLICATION_ERROR', 'The AirTicketRQ service returned an error: (AirTicketLLSRQ: UNABLE TO PROCESS).'],
  PAYMENT_CARD_ISSUE: [
    'APPLICATION_ERROR',
    'At least one fulfillment operation was not processed correctly. The transaction was declined due to an invalid card number.',
  ],
};

function fail(message: string): never {
  throw new TypeError(`sabre-client/testing: ${message}`);
}

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
/** Los vuelos de una reserva sembrada: solo se sabe cuántos son. */
const seededFlights = (count: number): FakeFlight[] =>
  Array.from({ length: count }, (_, index) => ({ itemId: String(index + 1), flightNumber: 100 + index, airlineCode: FAKE_AIRLINE }));

/**
 * Los vuelos de `createBooking`, como los devuelve Get Booking: `HK` en vez de `NN`, la hora con
 * segundos y `itemId` por posición. Lo que falte en el request (`flights: [{}]`) queda como en una
 * reserva sembrada.
 */
function bookedFlights(value: unknown): FakeFlight[] {
  const flights = Array.isArray(value) ? (value as Array<Partial<FlightToBook> | null>) : [];
  return seededFlights(Math.max(flights.length, 1)).map((seeded, index) => {
    const flight = flights[index] ?? {};
    const departureTime = typeof flight.departureTime === 'string' ? flight.departureTime.replace(/^(\d{2}:\d{2})$/, '$1:00') : undefined;
    const seats = (Array.isArray(flight.seats) ? flight.seats : []).flatMap(({ number }) =>
      number === undefined ? [] : [{ number, statusCode: 'HK', statusName: 'Confirmed' as const }],
    );
    const booked: FakeFlight = {
      ...seeded,
      ...(flight.flightNumber === undefined ? {} : { flightNumber: flight.flightNumber }),
      ...(flight.airlineCode === undefined ? {} : { airlineCode: flight.airlineCode }),
      ...(flight.toAirportCode === undefined ? {} : { toAirportCode: flight.toAirportCode }),
      ...(flight.departureDate === undefined ? {} : { departureDate: flight.departureDate }),
      ...(departureTime === undefined ? {} : { departureTime }),
      ...(flight.bookingClass === undefined ? {} : { bookingClass: flight.bookingClass }),
      ...(flight.fromAirportCode === undefined ? {} : { fromAirportCode: flight.fromAirportCode, flightStatusCode: 'HK', flightStatusName: 'Confirmed' }),
      ...(seats.length === 0 ? {} : { seats }),
    };
    return { ...booked, ...fakeArrival(booked) };
  });
}

const appError = (type: string, description: string, category = 'APPLICATION_ERROR') => ({ category, type, description });

function toTicket(value: unknown, label: string, today: string): Ticket {
  if (typeof value !== 'object' || value === null) fail(`${label} must be an object`);
  const ticket = value as QueueFakeTicket;
  if (typeof ticket.number !== 'string' || !/^[0-9A-Z]{13}$/.test(ticket.number)) fail(`${label}.number must be a ticket number of 13 characters`);
  if (ticket.ticketStatusCode !== undefined && ticket.ticketStatusCode !== 'TE' && ticket.ticketStatusCode !== 'TV')
    fail(`${label}.ticketStatusCode must be TE or TV`);
  return { number: ticket.number, ticketStatusCode: ticket.ticketStatusCode ?? 'TE', date: ticket.date ?? today, total: DEFAULT_TOTAL, committed: true };
}

function validateFulfillOutcome(value: unknown, label: string): QueueFakeFulfillOutcome {
  if (value === 'issued' || value === 'partial') return value;
  if (typeof value !== 'object' || value === null) fail(`${label} must be 'issued', 'partial' or an object`);
  const outcome = value as Record<string, unknown>;
  if ('uncertain' in outcome) {
    if (!FULFILL_REASONS.has(String(outcome.uncertain))) fail(`${label}.uncertain is not a reason of tickets.fulfill`);
  } else if ('downline' in outcome) {
    if (!(String(outcome.downline) in DOWNLINE_TEXT)) fail(`${label}.downline must be ${Object.keys(DOWNLINE_TEXT).join(', ')}`);
  } else if (typeof outcome.error !== 'string' || outcome.error === '') {
    fail(`${label} must have uncertain, downline or error`);
  }
  return value as QueueFakeFulfillOutcome;
}

function validateVoidOutcome(value: unknown, label: string): QueueFakeVoidOutcome {
  if (value === 'voided') return value;
  if (typeof value !== 'object' || value === null || !VOID_REASONS.has(String((value as { uncertain?: unknown }).uncertain))) {
    fail(`${label} must be 'voided' or { uncertain: ${[...VOID_REASONS].join(' | ')} }`);
  }
  const { uncertain, voided } = value as { uncertain: string; voided?: unknown };
  if (uncertain === 'PARTIALLY_APPLIED' && voided !== undefined) fail(`${label}.voided does not apply to PARTIALLY_APPLIED: it always voids the first ticket`);
  return value as QueueFakeVoidOutcome;
}

/** Lo que `createQueueFake` toma de la parte REST. */
export interface BookingHandler {
  /** El despachador REST del fake. Devuelve `undefined` si la URL no es REST. */
  handle: (url: string, body: string) => Response | 'transport' | 'abort' | undefined;
  ticketing: QueueFakeTicketingControl;
}

/** La parte REST del fake: el despachador y el control de los desenlaces. */
export function createBookingHandler(
  options: { bookings?: Readonly<Record<string, QueueFakeBooking>>; ticketing?: QueueFakeTicketing },
  now: () => Date,
  record: (command: BookingFakeCommand, locator?: string) => void,
): BookingHandler {
  const today = () => now().toISOString().slice(0, 10);
  const bookings = new Map<string, Booking>();
  for (const [locator, seed] of Object.entries(options.bookings ?? {})) {
    if (!LOCATOR.test(locator)) fail(`bookings['${locator}']: the key must be a locator of 6 uppercase alphanumeric characters`);
    if (typeof seed !== 'object' || seed === null) fail(`bookings['${locator}'] must be an object`);
    if (seed.flights !== undefined && (!Number.isInteger(seed.flights) || seed.flights < 0)) fail(`bookings['${locator}'].flights must be an integer >= 0`);
    if (seed.tickets !== undefined && !Array.isArray(seed.tickets)) fail(`bookings['${locator}'].tickets must be a list`);
    bookings.set(locator, {
      flights: seededFlights(seed.flights ?? 1),
      tickets: (seed.tickets ?? []).map((ticket, index) => toTicket(ticket, `bookings['${locator}'].tickets[${index}]`, today())),
    });
  }
  const ticketing = options.ticketing ?? {};
  if (typeof ticketing !== 'object' || ticketing === null) fail('ticketing must be an object');
  if (ticketing.fulfill !== undefined && !Array.isArray(ticketing.fulfill)) fail('ticketing.fulfill must be a list');
  if (ticketing.void !== undefined && !Array.isArray(ticketing.void)) fail('ticketing.void must be a list');
  const fulfillQueue = (ticketing.fulfill ?? []).map((outcome, index) => validateFulfillOutcome(outcome, `ticketing.fulfill[${index}]`));
  const voidQueue = (ticketing.void ?? []).map((outcome, index) => validateVoidOutcome(outcome, `ticketing.void[${index}]`));

  let created = 0;
  let issuedCount = 0;
  const nextLocator = () => {
    let locator: string;
    do {
      created += 1;
      locator = `FAKE${String.fromCharCode(64 + Math.ceil(created / 26))}${String.fromCharCode(64 + (((created - 1) % 26) + 1))}`;
    } while (bookings.has(locator));
    return locator;
  };
  const nextTicket = (flights: readonly FakeFlight[]): Ticket => {
    issuedCount += 1;
    return {
      number: `999${String(issuedCount).padStart(10, '0')}`,
      ticketStatusCode: 'TE',
      date: today(),
      total: fakeFare(flights) ?? DEFAULT_TOTAL,
      committed: true,
    };
  };
  const ticketJson = (ticket: Ticket) => ({
    number: ticket.number,
    date: ticket.date,
    airlineCode: 'XX',
    travelerIndex: 1,
    flightCoupons: [],
    payment: { total: ticket.total, currencyCode: 'USD' },
    ticketStatusName: ticket.ticketStatusCode === 'TE' ? 'Issued' : 'Voided',
    ticketStatusCode: ticket.ticketStatusCode,
  });
  const bookingJson = (locator: string, booking: Booking) => ({
    bookingId: locator,
    startDate: booking.flights[0]?.departureDate ?? today(),
    isTicketed: booking.tickets.some((ticket) => ticket.committed),
    flights: booking.flights,
    travelers: [{ givenName: 'TEST', surname: 'PASSENGER' }],
    flightTickets: booking.tickets.filter((ticket) => ticket.committed).map(ticketJson),
  });
  const notFound = () => json(200, { errors: [appError('BOOKING_NOT_FOUND', 'Booking cannot be found.', 'RESOURCE_NOT_FOUND')] });
  const parse = (body: string): Record<string, unknown> => {
    try {
      const value: unknown = JSON.parse(body);
      return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };

  const fulfill = (request: Record<string, unknown>): Response | 'transport' | 'abort' => {
    const locator = String(request.confirmationId ?? '');
    record('fulfill', locator);
    const booking = bookings.get(locator);
    if (booking === undefined) return notFound();
    const outcome = fulfillQueue.shift() ?? 'issued';
    const echo = { ...request };
    const issue = (committed = true): Ticket[] => {
      const ticket = { ...nextTicket(booking.flights), committed };
      booking.tickets.push(ticket);
      return [ticket];
    };
    const ticketsOut = (tickets: Ticket[]) =>
      tickets.map((ticket) => ({ ...ticketJson(ticket), isCommitted: ticket.committed, travelerGivenName: 'TEST', travelerSurname: 'PASSENGER' }));

    if (typeof outcome === 'object' && 'error' in outcome) {
      return json(200, { request: echo, errors: [appError(outcome.error, outcome.description ?? `No new tickets have been issued (${outcome.error}).`)] });
    }
    if (typeof outcome === 'object' && 'downline' in outcome) {
      return json(200, { request: echo, errors: [appError('DOWNLINE_SERVICE_ERROR', DOWNLINE_TEXT[outcome.downline])] });
    }
    if (outcome === 'issued' || outcome === 'partial') {
      if (booking.tickets.some((ticket) => ticket.ticketStatusCode === 'TE')) {
        return json(200, {
          request: echo,
          errors: [appError('BOOKING_FULFILLED', 'The fulfillment operation cannot be processed. The booking is already fulfilled.')],
        });
      }
      const tickets = issue();
      return json(200, {
        timestamp: now().toISOString().slice(0, 19),
        tickets: ticketsOut(tickets),
        request: echo,
        ...(outcome === 'partial'
          ? {
              warnings: [
                appError(
                  'PARTIAL_FULFILLMENT',
                  'At least one fulfillment operation was not processed correctly. Ticket issuance was unsuccessful due to a missing form of identification (FOID).',
                  'WARNING',
                ),
              ],
            }
          : {}),
      });
    }
    const { uncertain: reason } = outcome;
    const issues = outcome.issued ?? ISSUES_BY_DEFAULT.has(reason);
    const tickets = issues ? issue(reason !== 'NOT_COMMITTED') : [];
    switch (reason) {
      case 'TRANSPORT':
        return 'transport';
      case 'ABORTED':
        return 'abort';
      case 'GATEWAY_5XX':
        return json(503, { errorCode: 'ERR.2SG.PROVIDER.ERROR', message: 'sabre-client/testing: forced 503' });
      case 'UNPARSEABLE':
        return new Response('<html>sabre-client/testing: forced unreadable body</html>', { status: 200 });
      case 'NOT_COMMITTED':
        return json(200, { timestamp: now().toISOString().slice(0, 19), tickets: ticketsOut(tickets), request: echo });
      default: {
        const [category, description] = UNCERTAIN_TEXT[reason]!;
        const item = appError(reason, description, category);
        return json(200, {
          request: echo,
          ...(tickets.length > 0 ? { tickets: ticketsOut(tickets) } : {}),
          ...(category === 'WARNING' ? { warnings: [item] } : { errors: [item] }),
        });
      }
    }
  };

  /**
   * Toma el siguiente desenlace de `ticketing.void`, la lista que comparten `booking.cancel` con
   * `VOID` y `tickets.void`, y anula lo que diga de `live`. `forced` es la respuesta, si no es el
   * void normal; `done` dice si se anularon todos.
   */
  const takeVoid = (
    live: Ticket[],
    echo: Record<string, unknown>,
    partial: boolean,
  ): { done: boolean; voidedTickets: string[]; forced?: Response | 'transport' | 'abort' } => {
    const next = voidQueue[0];
    if (next !== undefined && next !== 'voided' && next.uncertain === 'PARTIALLY_APPLIED' && (partial || live.length < 2)) {
      // Un 400, y no un `throw` dentro de `fetch`: el SDK lo tomaría por un fallo de red incierto.
      const reason = partial ? 'cannot be combined with ALLOW_PARTIAL_CANCEL' : 'needs at least two tickets to void';
      const description = `sabre-client/testing: ticketing.void PARTIALLY_APPLIED ${reason}`;
      return { done: false, voidedTickets: [], forced: json(400, { errors: [{ code: 'NOT_SIMULATED', description }] }) };
    }
    const outcome = voidQueue.shift() ?? 'voided';
    const only = outcome !== 'voided' && outcome.uncertain === 'PARTIALLY_APPLIED';
    const done = outcome === 'voided' || (outcome.uncertain !== 'PARTIALLY_APPLIED' && outcome.voided !== false);
    const voided = only ? live.slice(0, 1) : done ? live : [];
    for (const ticket of voided) ticket.ticketStatusCode = 'TV';
    const voidedTickets = voided.map((ticket) => ticket.number);
    if (outcome === 'voided') return { done, voidedTickets };
    const forced = (): Response | 'transport' | 'abort' => {
      switch (outcome.uncertain) {
        case 'TRANSPORT':
          return 'transport';
        case 'ABORTED':
          return 'abort';
        case 'GATEWAY_5XX':
          return json(503, { errorCode: 'ERR.2SG.PROVIDER.ERROR', message: 'sabre-client/testing: forced 503' });
        case 'UNPARSEABLE':
          return new Response('<html>sabre-client/testing: forced unreadable body</html>', { status: 200 });
        case 'PARTIALLY_APPLIED':
          return json(200, { request: echo, voidedTickets, errors: [appError('UNABLE_TO_VOID_TICKET', 'Unable to void ticket.', 'CANCELLATION_ERROR')] });
        case 'INTERNAL_SERVER_TIMEOUT':
          return json(200, {
            request: echo,
            errors: [appError('INTERNAL_SERVER_TIMEOUT', 'The service exceeded its processing time and the request timed out.')],
          });
        case 'DOWNLINE_SERVICE_ERROR': {
          // Con `ALLOW_PARTIAL_CANCEL`, Sabre manda como aviso los fallos de los servicios downline.
          const category = partial ? 'WARNING' : 'APPLICATION_ERROR';
          return json(200, {
            request: echo,
            errors: [appError('DOWNLINE_SERVICE_ERROR', 'sabre-client/testing: forced downline service error', category)],
          });
        }
        case 'END_TRANSACTION_PROBLEM':
          return json(200, {
            request: echo,
            voidedTickets,
            errors: [appError('END_TRANSACTION_PROBLEM', 'Confirmation is pending. Redisplay the booking', 'WARNING')],
          });
      }
    };
    return { done, voidedTickets, forced: forced() };
  };

  const cancel = (request: Record<string, unknown>): Response | 'transport' | 'abort' => {
    const locator = String(request.confirmationId ?? '');
    record('cancelBooking', locator);
    const booking = bookings.get(locator);
    if (booking === undefined) return notFound();
    const echo = { errorHandlingPolicy: 'HALT_ON_ERROR', ...request };
    const live = booking.tickets.filter((ticket) => ticket.ticketStatusCode === 'TE');
    if (request.flightTicketOperation === 'VOID') {
      if (live.length === 0) {
        return json(200, {
          request: echo,
          errors: [
            appError('NO_ITEMS_CANCELLED', 'Nothing was cancelled - cancellation was interrupted due to errors', 'WARNING'),
            appError('UNABLE_TO_VOID_TICKET', 'Unable to void ticket.', 'CANCELLATION_ERROR'),
          ],
        });
      }
      const { done, voidedTickets, forced } = takeVoid(live, echo, request.errorHandlingPolicy === 'ALLOW_PARTIAL_CANCEL');
      if (done && request.cancelAll === true) booking.flights = [];
      if (forced !== undefined) return forced;
      return json(200, {
        timestamp: now().toISOString().slice(0, 19),
        request: echo,
        voidedTickets,
        ...(request.retrieveBooking === true ? { booking: bookingJson(locator, booking) } : {}),
      });
    }
    if (request.cancelAll === true) booking.flights = [];
    return json(200, {
      timestamp: now().toISOString().slice(0, 19),
      request: echo,
      ...(request.retrieveBooking === true ? { booking: bookingJson(locator, booking) } : {}),
    });
  };

  const voidTickets = (request: Record<string, unknown>): Response | 'transport' | 'abort' => {
    // El spec admite un sufijo `/NN` tras los 13 caracteres: aquí es el mismo boleto.
    const byNumber = Array.isArray(request.tickets) ? request.tickets.map((number) => String(number).replace(/\/\d{2}$/, '')) : undefined;
    const byLocator = request.confirmationId === undefined ? undefined : String(request.confirmationId);
    // Con `tickets`, la reserva es la del primer boleto que exista: todos deben ser de la misma.
    const locatorOf = (number: string) => [...bookings].find(([, { tickets }]) => tickets.some((ticket) => ticket.number === number))?.[0];
    const locator = byLocator ?? byNumber?.map(locatorOf).find((found) => found !== undefined);
    record('voidTickets', locator);
    const echo = { errorHandlingPolicy: 'HALT_ON_ERROR', ...request, voidNonElectronicTickets: false };
    const nothingVoided = (...causes: Array<ReturnType<typeof appError>>) =>
      json(200, {
        timestamp: now().toISOString().slice(0, 19),
        request: echo,
        errors: [appError('NO_TICKETS_VOIDED', 'No tickets voided', 'WARNING'), ...causes],
      });
    if (byNumber !== undefined && byLocator !== undefined) {
      return nothingVoided(appError('INVALID_FLAGS_COMBINATION', 'Properties confirmationId and tickets cannot be combined.', 'BAD_REQUEST'));
    }
    const booking = locator === undefined ? undefined : bookings.get(locator);
    if (byLocator !== undefined && booking === undefined) return notFound();
    const alive = (booking?.tickets ?? []).filter((ticket) => ticket.ticketStatusCode === 'TE');
    // Con `tickets`, en el orden del request.
    const live = byNumber === undefined ? alive : byNumber.flatMap((number) => alive.filter((ticket) => ticket.number === number));
    const unable = (byNumber ?? []).filter((number) => !live.some((ticket) => ticket.number === number));
    const partial = request.errorHandlingPolicy === 'ALLOW_PARTIAL_CANCEL';
    const unableItem = () => appError('UNABLE_TO_VOID_TICKET', 'Unable to void ticket.', partial ? 'WARNING' : 'CANCELLATION_ERROR');
    if (live.length === 0 || (unable.length > 0 && !partial)) return nothingVoided(unableItem());

    const { voidedTickets, forced } = takeVoid(live, echo, partial);
    if (forced !== undefined) return forced;
    return json(200, {
      timestamp: now().toISOString().slice(0, 19),
      request: echo,
      voidedTickets,
      ...(unable.length > 0 ? { errors: unable.map(unableItem) } : {}),
    });
  };

  const shopping = createShoppingHandler((locator) => bookings.get(locator)?.flights, record);

  const handle: BookingHandler['handle'] = (url, body) => {
    const path = new URL(url, 'https://fake.invalid').pathname;
    if (path.endsWith('/auth/token')) {
      record('token');
      return json(200, { access_token: 'FAKE-TOKEN', token_type: 'bearer', expires_in: 604800 });
    }
    if (!path.startsWith('/v1/trip/orders/')) return shopping(path, parse(body));
    const request = parse(body);
    switch (path.slice('/v1/trip/orders/'.length)) {
      case 'createBooking': {
        const locator = nextLocator();
        record('createBooking', locator);
        bookings.set(locator, { flights: bookedFlights((request.flightDetails as { flights?: unknown } | undefined)?.flights), tickets: [] });
        return json(200, { timestamp: now().toISOString().slice(0, 19), confirmationId: locator, request });
      }
      case 'getBooking': {
        const locator = String(request.confirmationId ?? '');
        record('getBooking', locator);
        const booking = bookings.get(locator);
        return booking === undefined ? notFound() : json(200, { timestamp: now().toISOString().slice(0, 19), ...bookingJson(locator, booking) });
      }
      case 'cancelBooking':
        return cancel(request);
      case 'fulfillFlightTickets':
        return fulfill(request);
      case 'voidFlightTickets':
        return voidTickets(request);
      default:
        return json(404, { errorCode: 'ERR.2SG.NOT_FOUND', message: `sabre-client/testing: ${path} is not simulated` });
    }
  };

  const next = (outcomes: QueueFakeNextOutcomes): void => {
    if (typeof outcomes !== 'object' || outcomes === null) fail('ticketing.next expects { fulfill, void }');
    const unknown = Object.keys(outcomes).filter((key) => key !== 'fulfill' && key !== 'void');
    if (unknown.length > 0) fail(`ticketing.next does not accept ${unknown.join(', ')}: use fulfill or void`);
    const list = <T>(value: T | readonly T[] | undefined): readonly T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value as T]);
    // Se valida todo antes de tocar las listas: un desenlace inválido no deja la mitad puesta.
    const fulfills = list(outcomes.fulfill).map((outcome, index) => validateFulfillOutcome(outcome, `ticketing.next fulfill[${index}]`));
    const voids = list(outcomes.void).map((outcome, index) => validateVoidOutcome(outcome, `ticketing.next void[${index}]`));
    fulfillQueue.unshift(...fulfills);
    voidQueue.unshift(...voids);
  };

  return { handle, ticketing: { next } };
}

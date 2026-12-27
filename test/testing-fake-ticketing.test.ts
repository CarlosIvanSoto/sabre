// El fake de sabre-client/testing con reserva, emisión y void por REST (#242, F3.1, ADR-031).
import { describe, expect, it } from 'vitest';
import { Sabre, SabreBusinessError, SabreUncertainOutcomeError, type SabreUncertainOutcomeReason, type VoidTicketsRequest } from '../src/index.js';
import { createQueueFake, type QueueFakeOptions } from '../src/testing/index.js';
import { config } from './helpers.js';

const NOW = new Date('2026-11-13T16:00:00Z');

function client(options: QueueFakeOptions = {}) {
  const fake = createQueueFake({ now: () => NOW, ...options });
  const sabre = new Sabre(config({ fetch: fake.fetch, retry: { maxRetries: 0 } }));
  return { fake, sabre };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => expect.fail('se esperaba un error'),
    (error: unknown) => error,
  );
}

const fulfillRequest = (confirmationId: string) => ({
  confirmationId,
  fulfillments: [{ payment: { primaryFormOfPayment: 1 } }],
  formsOfPayment: [{ type: 'CASH' as const }],
  designatePrinters: [{ profileNumber: 1 }],
});
const voidAll = (confirmationId: string) => ({ confirmationId, cancelAll: true, flightTicketOperation: 'VOID' as const, retrieveBooking: true });

describe('W4 contra el fake', () => {
  it('create → fulfill → verify → cancel VOID → verify, como en CERT', async () => {
    const { fake, sabre } = client();
    const { confirmationId } = await sabre.booking.create({ flightDetails: { flights: [{}] } } as never);
    expect(confirmationId).toBe('FAKEAA');

    const issued = await sabre.tickets.fulfill(fulfillRequest(confirmationId));
    expect(issued).toMatchObject({ status: 'issued', tickets: [{ ticketStatusCode: 'TE', isCommitted: true }] });
    const number = issued.tickets[0]!.number;

    const booking = await sabre.booking.get({ confirmationId });
    expect(booking.isTicketed).toBe(true);
    expect(booking.flightTickets?.map((t) => [t.number, t.ticketStatusCode])).toEqual([[number, 'TE']]);
    expect(booking.respondedAt).toBe(`${booking.timestamp}Z`);
    await expect(sabre.tickets.verify({ confirmationId, expectedTickets: [number] })).resolves.toMatchObject({ status: 'issued' });

    const voided = await sabre.booking.cancel(voidAll(confirmationId));
    expect(voided.voidedTickets).toEqual([number]);

    const after = await sabre.booking.get({ confirmationId });
    expect(after.isTicketed).toBe(true);
    expect(after.flights).toEqual([]);
    expect(after.flightTickets?.map((t) => t.ticketStatusCode)).toEqual(['TV']);
    await expect(sabre.tickets.verify({ confirmationId })).resolves.toMatchObject({ status: 'notFound' });

    expect(fake.calls.filter((call) => call.command !== 'token').map((call) => `${call.command}:${call.locator}`)).toEqual([
      'createBooking:FAKEAA',
      'fulfill:FAKEAA',
      'getBooking:FAKEAA',
      'getBooking:FAKEAA',
      'cancelBooking:FAKEAA',
      'getBooking:FAKEAA',
      'getBooking:FAKEAA',
    ]);
  });

  it('una segunda emisión sobre la misma reserva da BOOKING_FULFILLED', async () => {
    const { sabre } = client({ bookings: { ABCDEF: {} } });
    await sabre.tickets.fulfill(fulfillRequest('ABCDEF'));
    const thrown = await rejection(sabre.tickets.fulfill(fulfillRequest('ABCDEF')));

    expect(thrown).toBeInstanceOf(SabreBusinessError);
    expect(thrown).toMatchObject({ code: 'BOOKING_FULFILLED' });
  });

  it('VOID sin boletos da NO_ITEMS_CANCELLED con UNABLE_TO_VOID_TICKET y no cancela nada', async () => {
    const { sabre } = client({ bookings: { ABCDEF: { flights: 2 } } });
    const thrown = (await rejection(sabre.booking.cancel(voidAll('ABCDEF')))) as SabreBusinessError;

    expect(thrown.code).toBe('NO_ITEMS_CANCELLED');
    expect(thrown.errors.map((error) => error.code)).toEqual(['UNABLE_TO_VOID_TICKET']);
    expect((await sabre.booking.get({ confirmationId: 'ABCDEF' })).flights).toHaveLength(2);
  });

  it('sin VOID, cancelAll cancela la reserva', async () => {
    const { sabre } = client({ bookings: { ABCDEF: {} } });
    await sabre.booking.cancel({ confirmationId: 'ABCDEF', cancelAll: true });
    expect((await sabre.booking.get({ confirmationId: 'ABCDEF' })).flights).toEqual([]);
  });

  it('las reservas sembradas traen sus boletos; una que no existe da BOOKING_NOT_FOUND', async () => {
    const { sabre } = client({ bookings: { ABCDEF: { tickets: [{ number: '0010000000001' }, { number: '0010000000002', ticketStatusCode: 'TV' }] } } });
    const result = await sabre.tickets.verify({ confirmationId: 'ABCDEF' });

    expect(result).toMatchObject({ status: 'issued', tickets: [{ number: '0010000000001' }] });
    await expect(sabre.booking.get({ confirmationId: 'ZZZZZZ' })).rejects.toMatchObject({ code: 'BOOKING_NOT_FOUND' });
  });
});

describe('tickets.fulfill: desenlaces forzados', () => {
  it('partial emite y avisa PARTIAL_FULFILLMENT', async () => {
    const { sabre } = client({ bookings: { ABCDEF: {} }, ticketing: { fulfill: ['partial'] } });
    const result = await sabre.tickets.fulfill(fulfillRequest('ABCDEF'));

    expect(result.status).toBe('partial');
    expect(result.warnings.map((warning) => warning.code)).toEqual(['PARTIAL_FULFILLMENT']);
  });

  it.each<[SabreUncertainOutcomeReason, 'issued' | 'notFound' | 'notCommitted']>([
    ['UNABLE_TO_RETRIEVE_TICKETS', 'issued'],
    ['FULFILLMENT_NOT_CONFIRMED', 'notFound'],
    ['INTERNAL_SERVER_TIMEOUT', 'issued'],
    ['DOWNLINE_SERVICE_ERROR', 'notFound'],
    ['PAYMENT_CARD_ISSUE', 'notFound'],
    ['TRANSPORT', 'issued'],
    ['GATEWAY_5XX', 'issued'],
    ['UNPARSEABLE', 'issued'],
    ['ABORTED', 'issued'],
  ])('%s forzado lanza incierto, y verify da %s', async (reason, verified) => {
    const { sabre } = client({ bookings: { ABCDEF: {} }, ticketing: { fulfill: [{ uncertain: reason as never }] } });
    const thrown = await rejection(sabre.tickets.fulfill(fulfillRequest('ABCDEF')));

    expect(thrown).toBeInstanceOf(SabreUncertainOutcomeError);
    expect((thrown as SabreUncertainOutcomeError).reason).toBe(reason);
    expect((await sabre.tickets.verify({ confirmationId: 'ABCDEF' })).status).toBe(verified);
  });

  it('NOT_COMMITTED trae el boleto, que no aparece en el PNR: verify con expectedTickets da notCommitted', async () => {
    const { sabre } = client({ bookings: { ABCDEF: {} }, ticketing: { fulfill: [{ uncertain: 'NOT_COMMITTED' }] } });
    const thrown = (await rejection(sabre.tickets.fulfill(fulfillRequest('ABCDEF')))) as SabreUncertainOutcomeError;

    expect(thrown.reason).toBe('NOT_COMMITTED');
    expect(thrown.tickets).toHaveLength(1);
    const expectedTickets = thrown.tickets.map((ticket) => ticket.number);
    await expect(sabre.tickets.verify({ confirmationId: 'ABCDEF', expectedTickets })).resolves.toMatchObject({
      status: 'notCommitted',
      missing: expectedTickets,
    });
  });

  it('issued: false deja la reserva sin emitir aunque la reason suela emitir', async () => {
    const { sabre } = client({ bookings: { ABCDEF: {} }, ticketing: { fulfill: [{ uncertain: 'GATEWAY_5XX', issued: false }] } });
    await rejection(sabre.tickets.fulfill(fulfillRequest('ABCDEF')));
    await expect(sabre.tickets.verify({ confirmationId: 'ABCDEF' })).resolves.toMatchObject({ status: 'notFound' });
  });

  it.each([
    ['INVALID_TICKET_STOCK', 'INVALID TICKET STOCK-0096'],
    ['COMMISSION_REQUIRED', 'COMMISSION REQUIRED-0260'],
    ['HARDCOPY_PRINTER', 'USE PTR/-0052'],
    ['SECURE_FLIGHT', 'PASSENGER SECURITY DATA REQUIRED PLEASE UPDATE AND RETRY-1829'],
  ] as const)('el DOWNLINE_SERVICE_ERROR de CERT %s, con su texto', async (downline, textPart) => {
    const { sabre } = client({ bookings: { ABCDEF: {} }, ticketing: { fulfill: [{ downline }] } });
    const thrown = (await rejection(sabre.tickets.fulfill(fulfillRequest('ABCDEF')))) as SabreUncertainOutcomeError;

    expect(thrown.reason).toBe('DOWNLINE_SERVICE_ERROR');
    expect(thrown.message).toContain(textPart);
  });

  it('un error del catálogo forzado sale como SabreBusinessError', async () => {
    const { sabre } = client({ bookings: { ABCDEF: {} }, ticketing: { fulfill: [{ error: 'PRICE_MISMATCH' }] } });
    await expect(sabre.tickets.fulfill(fulfillRequest('ABCDEF'))).rejects.toMatchObject({ name: 'SabreBusinessError', code: 'PRICE_MISMATCH' });
  });

  it('los desenlaces se consumen en orden y después vuelve el normal', async () => {
    const { sabre } = client({ bookings: { ABCDEF: {} }, ticketing: { fulfill: [{ downline: 'COMMISSION_REQUIRED' }] } });
    await rejection(sabre.tickets.fulfill(fulfillRequest('ABCDEF')));
    await expect(sabre.tickets.fulfill(fulfillRequest('ABCDEF'))).resolves.toMatchObject({ status: 'issued' });
  });
});

describe('booking.cancel con VOID: desenlaces forzados', () => {
  it.each(['END_TRANSACTION_PROBLEM', 'INTERNAL_SERVER_TIMEOUT', 'DOWNLINE_SERVICE_ERROR', 'TRANSPORT', 'GATEWAY_5XX', 'UNPARSEABLE', 'ABORTED'] as const)(
    '%s lanza incierto, y por defecto el void se hizo',
    async (reason) => {
      const { sabre } = client({ bookings: { ABCDEF: { tickets: [{ number: '0010000000001' }] } }, ticketing: { void: [{ uncertain: reason }] } });
      const thrown = await rejection(sabre.booking.cancel(voidAll('ABCDEF')));

      expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason, operation: 'booking.cancel' });
      await expect(sabre.tickets.verify({ confirmationId: 'ABCDEF' })).resolves.toMatchObject({ status: 'notFound' });
    },
  );

  it('DOWNLINE_SERVICE_ERROR llega como aviso con ALLOW_PARTIAL_CANCEL (#298)', async () => {
    const { sabre } = client({
      bookings: { ABCDEF: { tickets: [{ number: '0010000000001' }] } },
      ticketing: { void: [{ uncertain: 'DOWNLINE_SERVICE_ERROR' }] },
    });
    const thrown = await rejection(sabre.booking.cancel({ ...voidAll('ABCDEF'), errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL' }));

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'DOWNLINE_SERVICE_ERROR', warnings: [{ code: 'DOWNLINE_SERVICE_ERROR' }] });
  });

  it('voided: false deja el boleto vigente', async () => {
    const { sabre } = client({
      bookings: { ABCDEF: { tickets: [{ number: '0010000000001' }] } },
      ticketing: { void: [{ uncertain: 'GATEWAY_5XX', voided: false }] },
    });
    await rejection(sabre.booking.cancel(voidAll('ABCDEF')));
    await expect(sabre.tickets.verify({ confirmationId: 'ABCDEF' })).resolves.toMatchObject({ status: 'issued' });
  });
});

describe('booking.cancel con VOID: PARTIALLY_APPLIED forzado (#298)', () => {
  it('anula solo el primer boleto, no cancela la reserva y responde un error', async () => {
    const { sabre } = client({
      bookings: { ABCDEF: { tickets: [{ number: '0010000000001' }, { number: '0010000000002' }] } },
      ticketing: { void: [{ uncertain: 'PARTIALLY_APPLIED' }] },
    });
    const thrown = (await rejection(sabre.booking.cancel(voidAll('ABCDEF')))) as Error;

    expect(thrown).toMatchObject({
      name: 'SabreUncertainOutcomeError',
      reason: 'PARTIALLY_APPLIED',
      operation: 'booking.cancel',
      tickets: [{ number: '0010000000001' }],
    });
    expect(thrown.cause).toMatchObject({ name: 'SabreBusinessError', code: 'UNABLE_TO_VOID_TICKET' });
    const booking = await sabre.booking.get({ confirmationId: 'ABCDEF' });
    expect(booking.flightTickets?.map((ticket) => ticket.ticketStatusCode)).toEqual(['TV', 'TE']);
    expect(booking.flights).toHaveLength(1);
  });

  it.each([
    ['un solo boleto', [{ number: '0010000000001' }], {}, 'al menos dos boletos', ['TE']],
    [
      'dos boletos, uno ya anulado',
      [{ number: '0010000000001', ticketStatusCode: 'TV' }, { number: '0010000000002' }],
      {},
      'al menos dos boletos',
      ['TV', 'TE'],
    ],
    [
      'ALLOW_PARTIAL_CANCEL',
      [{ number: '0010000000001' }, { number: '0010000000002' }],
      { errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL' },
      'ALLOW_PARTIAL_CANCEL',
      ['TE', 'TE'],
    ],
  ] as const)('con %s, rechaza con un mensaje claro, no anula nada y deja el desenlace en la lista', async (_case, tickets, extra, message, statuses) => {
    const { sabre } = client({
      bookings: { ABCDEF: { tickets }, GHIJKL: { tickets: [{ number: '0010000000003' }, { number: '0010000000004' }] } },
      ticketing: { void: [{ uncertain: 'PARTIALLY_APPLIED' }] },
    });
    const thrown = (await rejection(sabre.booking.cancel({ ...voidAll('ABCDEF'), ...extra }))) as Error;

    // No es un incierto: se confundiría con un desenlace forzado.
    expect(thrown).toMatchObject({ name: 'SabreGatewayError', status: 400, code: 'NOT_SIMULATED', retryable: false });
    expect(thrown.message).toContain('sabre-client/testing: ticketing.void PARTIALLY_APPLIED');
    expect(thrown.message).toContain(message);
    const booking = await sabre.booking.get({ confirmationId: 'ABCDEF' });
    expect(booking.flightTickets?.map((ticket) => ticket.ticketStatusCode)).toEqual(statuses);
    expect(booking.flights).toHaveLength(1);
    await expect(sabre.booking.cancel(voidAll('GHIJKL'))).rejects.toMatchObject({ reason: 'PARTIALLY_APPLIED', tickets: [{ number: '0010000000003' }] });
  });
});

describe('tickets.void contra el fake', () => {
  const [A, B, C] = ['0010000000001', '0010000000002', '0010000000003'] as const;
  const seeded = (options: QueueFakeOptions = {}) =>
    client({ bookings: { ABCDEF: { flights: 2, tickets: [{ number: A }, { number: B }] }, GHIJKL: { tickets: [{ number: C }] } }, ...options });
  const codes = async (sabre: Sabre, confirmationId = 'ABCDEF') =>
    (await sabre.booking.get({ confirmationId })).flightTickets?.map((ticket) => ticket.ticketStatusCode);

  it('por tickets: solo esos quedan en TV, la reserva sigue viva y se puede reemitir', async () => {
    const { fake, sabre } = seeded();
    await expect(sabre.tickets.void({ tickets: [A] })).resolves.toMatchObject({ voidedTickets: [A], warnings: [] });

    expect(await codes(sabre)).toEqual(['TV', 'TE']);
    const booking = await sabre.booking.get({ confirmationId: 'ABCDEF' });
    expect(booking.flights).toHaveLength(2);
    expect(booking.isTicketed).toBe(true);
    expect(fake.calls).toContainEqual({ command: 'voidTickets', locator: 'ABCDEF' });

    await sabre.tickets.void({ tickets: [B] });
    await expect(sabre.tickets.fulfill(fulfillRequest('ABCDEF'))).resolves.toMatchObject({ status: 'issued' });
  });

  it('por confirmationId anula todos los de esa reserva, y ninguno de otra', async () => {
    const { sabre } = seeded();
    await expect(sabre.tickets.void({ confirmationId: 'ABCDEF' })).resolves.toMatchObject({ voidedTickets: [A, B] });
    expect(await codes(sabre)).toEqual(['TV', 'TV']);
    expect(await codes(sabre, 'GHIJKL')).toEqual(['TE']);
  });

  it('un boleto que no se puede anular: HALT no anula nada, ALLOW_PARTIAL_CANCEL anula el resto y avisa', async () => {
    const { sabre } = seeded();
    const thrown = (await rejection(sabre.tickets.void({ tickets: [A, C] }))) as SabreBusinessError;
    expect(thrown.code).toBe('NO_TICKETS_VOIDED');
    expect(thrown.errors.map((error) => error.code)).toEqual(['UNABLE_TO_VOID_TICKET']);
    expect(await codes(sabre)).toEqual(['TE', 'TE']);

    const result = await sabre.tickets.void({ tickets: [A, C], errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL' });
    expect(result.status).toBe('partial');
    expect(result.voidedTickets).toEqual([A]);
    expect(result.warnings.map((warning) => warning.code)).toEqual(['UNABLE_TO_VOID_TICKET']);
    expect(await codes(sabre, 'GHIJKL')).toEqual(['TE']);
  });

  it('un boleto ya anulado, o que no existe, da NO_TICKETS_VOIDED; una reserva que no existe, BOOKING_NOT_FOUND', async () => {
    const { sabre } = seeded();
    await sabre.tickets.void({ tickets: [A] });
    await expect(sabre.tickets.void({ tickets: [A] })).rejects.toMatchObject({ code: 'NO_TICKETS_VOIDED' });
    await expect(sabre.tickets.void({ tickets: ['0019999999999'] })).rejects.toMatchObject({ code: 'NO_TICKETS_VOIDED' });
    await expect(sabre.tickets.void({ confirmationId: 'ZZZZZZ' })).rejects.toMatchObject({ code: 'BOOKING_NOT_FOUND' });
  });

  it('tickets con confirmationId, sin pasar por el SDK, responde como CERT y no anula', async () => {
    const { fake, sabre } = seeded();
    const response = await fake.fetch('https://fake.invalid/v1/trip/orders/voidFlightTickets', {
      method: 'POST',
      body: JSON.stringify({ tickets: [A], confirmationId: 'ABCDEF' }),
    });
    const body = (await response.json()) as { errors: Array<{ category: string; type: string }> };
    expect(response.status).toBe(200);
    expect(body.errors.map(({ category, type }) => `${category}:${type}`)).toEqual(['WARNING:NO_TICKETS_VOIDED', 'BAD_REQUEST:INVALID_FLAGS_COMBINATION']);
    expect(await codes(sabre)).toEqual(['TE', 'TE']);
  });

  it.each(['END_TRANSACTION_PROBLEM', 'DOWNLINE_SERVICE_ERROR', 'TRANSPORT', 'GATEWAY_5XX', 'UNPARSEABLE', 'ABORTED'] as const)(
    '%s forzado lanza incierto; voided dice si se hizo',
    async (reason) => {
      const { sabre } = seeded({ ticketing: { void: [{ uncertain: reason, voided: false }, { uncertain: reason }] } });
      const request = { tickets: [A] };

      await expect(sabre.tickets.void(request)).rejects.toMatchObject({ name: 'SabreUncertainOutcomeError', reason, operation: 'tickets.void' });
      expect(await codes(sabre)).toEqual(['TE', 'TE']);
      await expect(sabre.tickets.void(request)).rejects.toMatchObject({ reason });
      expect(await codes(sabre)).toEqual(['TV', 'TE']);
    },
  );

  it('PARTIALLY_APPLIED forzado anula el primer boleto y trae el error en cause', async () => {
    const { sabre } = seeded({ ticketing: { void: [{ uncertain: 'PARTIALLY_APPLIED' }] } });
    const thrown = await rejection(sabre.tickets.void({ tickets: [A, B] }));

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'PARTIALLY_APPLIED', operation: 'tickets.void', tickets: [{ number: A }] });
    expect((thrown as Error).cause).toMatchObject({ name: 'SabreBusinessError', code: 'UNABLE_TO_VOID_TICKET' });
    expect(await codes(sabre)).toEqual(['TV', 'TE']);
  });

  it('sigue el orden del request, no el de la reserva', async () => {
    const { sabre } = seeded({ ticketing: { void: [{ uncertain: 'PARTIALLY_APPLIED' }] } });
    await expect(sabre.tickets.void({ tickets: [B, A] })).rejects.toMatchObject({ reason: 'PARTIALLY_APPLIED', tickets: [{ number: B }] });
    expect(await codes(sabre)).toEqual(['TE', 'TV']);

    const other = seeded();
    await expect(other.sabre.tickets.void({ tickets: [B, A] })).resolves.toMatchObject({ status: 'voided', voidedTickets: [B, A] });
    // La reserva es la del primer boleto del request.
    const mixed = seeded();
    await mixed.sabre.tickets.void({ tickets: [C, A], errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL' });
    expect(mixed.fake.calls).toContainEqual({ command: 'voidTickets', locator: 'GHIJKL' });
    expect(await codes(mixed.sabre)).toEqual(['TE', 'TE']);
  });

  it.each<[string, VoidTicketsRequest, string]>([
    ['un solo boleto', { tickets: [A] }, 'al menos dos boletos'],
    ['ALLOW_PARTIAL_CANCEL', { tickets: [A, B], errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL' }, 'ALLOW_PARTIAL_CANCEL'],
  ])('PARTIALLY_APPLIED con %s se rechaza con un mensaje claro, sin anular ni gastar el desenlace', async (_label, request, message) => {
    const { sabre } = seeded({ ticketing: { void: [{ uncertain: 'PARTIALLY_APPLIED' }] } });
    const thrown = (await rejection(sabre.tickets.void(request))) as Error;
    expect(thrown).toMatchObject({ name: 'SabreGatewayError', status: 400, code: 'NOT_SIMULATED' });
    expect(thrown.message).toContain('sabre-client/testing: ticketing.void PARTIALLY_APPLIED');
    expect(thrown.message).toContain(message);
    expect(await codes(sabre)).toEqual(['TE', 'TE']);
    await expect(sabre.tickets.void({ tickets: [A, B] })).rejects.toMatchObject({ reason: 'PARTIALLY_APPLIED' });
  });

  it('INTERNAL_SERVER_TIMEOUT forzado es incierto; voided dice si se hizo', async () => {
    const { sabre } = seeded({ ticketing: { void: [{ uncertain: 'INTERNAL_SERVER_TIMEOUT', voided: false }, { uncertain: 'INTERNAL_SERVER_TIMEOUT' }] } });
    const expected = { name: 'SabreUncertainOutcomeError', reason: 'INTERNAL_SERVER_TIMEOUT', tickets: [], requestedTickets: [A] };

    await expect(sabre.tickets.void({ tickets: [A] })).rejects.toMatchObject(expected);
    expect(await codes(sabre)).toEqual(['TE', 'TE']);
    await expect(sabre.tickets.void({ tickets: [A] })).rejects.toMatchObject(expected);
    expect(await codes(sabre)).toEqual(['TV', 'TE']);
  });

  it('comparte la lista con booking.cancel: cada llamada toma el primero, en orden', async () => {
    const { sabre } = seeded({
      ticketing: {
        void: [
          { uncertain: 'INTERNAL_SERVER_TIMEOUT', voided: false },
          { uncertain: 'DOWNLINE_SERVICE_ERROR', voided: false },
          { uncertain: 'PARTIALLY_APPLIED' },
        ],
      },
    });

    await expect(sabre.booking.cancel(voidAll('ABCDEF'))).rejects.toMatchObject({ reason: 'INTERNAL_SERVER_TIMEOUT', operation: 'booking.cancel' });
    await expect(sabre.tickets.void({ tickets: [C] })).rejects.toMatchObject({ reason: 'DOWNLINE_SERVICE_ERROR', operation: 'tickets.void' });
    await expect(sabre.booking.cancel(voidAll('ABCDEF'))).rejects.toMatchObject({ reason: 'PARTIALLY_APPLIED', tickets: [{ number: A }] });
    await expect(sabre.tickets.void({ tickets: [B] })).resolves.toMatchObject({ voidedTickets: [B] });
  });

  it('un número con sufijo /NN es el mismo boleto', async () => {
    const { sabre } = seeded();
    await expect(sabre.tickets.void({ tickets: [`${A}/01`] })).resolves.toMatchObject({ voidedTickets: [A] });
    expect(await codes(sabre)).toEqual(['TV', 'TE']);
  });
});

describe('siembra inválida', () => {
  it.each([
    [{ bookings: { abc: {} } }, 'localizador'],
    [{ bookings: { ABCDEF: { flights: -1 } } }, 'flights'],
    [{ bookings: { ABCDEF: { tickets: [{ number: '12' }] } } }, 'number'],
    [{ bookings: { ABCDEF: { tickets: [{ number: '0010000000001', ticketStatusCode: 'RF' }] } } }, 'ticketStatusCode'],
    [{ ticketing: { fulfill: ['maybe'] } }, 'ticketing.fulfill[0]'],
    [{ ticketing: { fulfill: [{ uncertain: 'END_TRANSACTION_PROBLEM' }] } }, 'uncertain'],
    [{ ticketing: { fulfill: [{ downline: 'X' }] } }, 'downline'],
    [{ ticketing: { void: [{ uncertain: 'NOT_COMMITTED' }] } }, 'ticketing.void[0]'],
    [{ ticketing: { void: [{ uncertain: 'PARTIALLY_APPLIED', voided: false }] } }, 'ticketing.void[0].voided'],
  ])('%j falla al crear el fake', (options, message) => {
    expect(() => createQueueFake(options as never)).toThrow(message);
  });
});

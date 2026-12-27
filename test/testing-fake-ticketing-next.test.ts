// `fake.ticketing.next()` (#326): elegir el siguiente desenlace sin rearmar el fake.
import { describe, expect, it } from 'vitest';
import { Sabre } from '../src/index.js';
import { createQueueFake, type QueueFakeOptions } from '../src/testing/index.js';
import { config } from './helpers.js';

function client(options: QueueFakeOptions = {}) {
  const fake = createQueueFake({ now: () => new Date('2026-03-12T16:00:00Z'), ...options });
  return { fake, sabre: new Sabre(config({ fetch: fake.fetch, retry: { maxRetries: 0 } })) };
}

const request = {
  confirmationId: 'ABCDEF',
  fulfillments: [{ payment: { primaryFormOfPayment: 1 } }],
  formsOfPayment: [{ type: 'CASH' as const }],
  designatePrinters: [{ profileNumber: 1 }],
};
const twoTickets = { ABCDEF: { tickets: [{ number: '9990000000901' }, { number: '9990000000902' }] } };

describe('fake.ticketing.next', () => {
  it('fuerza el siguiente fulfill, una sola vez, con el fake ya en uso', async () => {
    const { fake, sabre } = client({ bookings: { ABCDEF: {} } });
    await sabre.booking.get({ confirmationId: 'ABCDEF' });

    fake.ticketing.next({ fulfill: { downline: 'COMMISSION_REQUIRED' } });
    await expect(sabre.tickets.fulfill(request)).rejects.toMatchObject({ reason: 'DOWNLINE_SERVICE_ERROR' });
    await expect(sabre.tickets.fulfill(request)).resolves.toMatchObject({ status: 'issued' });
  });

  it('va delante de los pendientes, que se conservan en su orden', async () => {
    const { fake, sabre } = client({ bookings: { ABCDEF: {} }, ticketing: { fulfill: [{ error: 'SEEDED_1' }, { error: 'SEEDED_2' }] } });
    fake.ticketing.next({ fulfill: [{ error: 'NEXT_1' }, { error: 'NEXT_2' }] });
    fake.ticketing.next({ fulfill: { error: 'LAST_CALL' } });

    for (const code of ['LAST_CALL', 'NEXT_1', 'NEXT_2', 'SEEDED_1', 'SEEDED_2']) {
      await expect(sabre.tickets.fulfill(request)).rejects.toMatchObject({ code });
    }
  });

  it('fuerza el siguiente void, por tickets.void o por booking.cancel', async () => {
    const { fake, sabre } = client({ bookings: twoTickets });
    fake.ticketing.next({ void: { uncertain: 'GATEWAY_5XX', voided: false } });
    await expect(sabre.tickets.void({ confirmationId: 'ABCDEF' })).rejects.toMatchObject({ reason: 'GATEWAY_5XX' });

    fake.ticketing.next({ void: { uncertain: 'PARTIALLY_APPLIED' } });
    await expect(sabre.booking.cancel({ confirmationId: 'ABCDEF', cancelAll: true, flightTicketOperation: 'VOID' })).rejects.toMatchObject({
      reason: 'PARTIALLY_APPLIED',
    });
    await expect(sabre.tickets.void({ confirmationId: 'ABCDEF' })).resolves.toMatchObject({ status: 'voided' });
  });

  it('un desenlace inválido lanza TypeError y no deja nada puesto', async () => {
    const { fake, sabre } = client({ bookings: { ABCDEF: {} } });
    expect(() => fake.ticketing.next({ fulfill: { error: 'X' }, void: 'nope' as never })).toThrow(TypeError);
    expect(() => fake.ticketing.next({ fulfil: 'issued' } as never)).toThrow('ticketing.next does not accept fulfil');
    expect(() => fake.ticketing.next(null as never)).toThrow(TypeError);
    await expect(sabre.tickets.fulfill(request)).resolves.toMatchObject({ status: 'issued' });
  });
});

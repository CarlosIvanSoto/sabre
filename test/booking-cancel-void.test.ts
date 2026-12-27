// booking.cancel con flightTicketOperation VOID (#236, ADR-031, sección 6), contra las respuestas
// grabadas en CERT (#231).
import { describe, expect, it, vi } from 'vitest';
import { type CancelBookingRequest, Sabre, SabreBusinessError, SabreGatewayError, SabreUncertainOutcomeError } from '../src/index.js';
import { voidFailureOutcome } from '../src/booking/booking-errors.js';
import voided from './fixtures/w4.sandbox-void-by-cancel-cancel-void.json';
import withoutTickets from './fixtures/w4.sandbox-cancel-void-without-tickets.json';
import { config, json } from './helpers.js';

const token = () => json(200, { access_token: 'T1', expires_in: 604800, token_type: 'bearer' });

function router(service: Array<Response | Error>) {
  return vi.fn<typeof globalThis.fetch>(async (input) => {
    if (String(input).includes('/auth/token')) return token();
    const next = service.shift();
    if (next === undefined) throw new Error(`sin respuesta para ${String(input)}`);
    if (next instanceof Error) throw next;
    return next;
  });
}

const serviceCalls = (fetch: ReturnType<typeof router>) => fetch.mock.calls.filter(([url]) => !String(url).includes('/auth/token'));
const cancel = (fetch: ReturnType<typeof router>, request: CancelBookingRequest, options = {}) => new Sabre(config({ fetch })).booking.cancel(request, options);

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => expect.fail('se esperaba un error'),
    (error: unknown) => error,
  );
}

const voidAll: CancelBookingRequest = { confirmationId: 'ABCDEF', targetPcc: 'P8X1', cancelAll: true, flightTicketOperation: 'VOID', retrieveBooking: true };
const pending = { category: 'WARNING', type: 'END_TRANSACTION_PROBLEM', description: 'Confirmation is pending. Redisplay the booking' };

describe('booking.cancel con VOID (CERT, 2026-11-13)', () => {
  it('el void grabado anula y cancela en una llamada: voidedTickets como lista de números', async () => {
    const fetch = router([json(voided.cancelVoid.response.status, voided.cancelVoid.response.body)]);
    const result = await cancel(fetch, voidAll);

    expect(result.voidedTickets).toEqual(['0060000000001']);
    expect(result.warnings).toEqual([]);
    expect(result.request).toMatchObject({ errorHandlingPolicy: 'HALT_ON_ERROR', flightTicketOperation: 'VOID' });
    expect(serviceCalls(fetch)).toHaveLength(1);
  });

  it('VOID sin boletos: NO_ITEMS_CANCELLED con UNABLE_TO_VOID_TICKET, y no se canceló nada', async () => {
    const thrown = await rejection(cancel(router([json(withoutTickets.void.response.status, withoutTickets.void.response.body)]), voidAll));

    expect(thrown).toBeInstanceOf(SabreBusinessError);
    expect(thrown).toMatchObject({ code: 'NO_ITEMS_CANCELLED', retryable: false });
    expect((thrown as SabreBusinessError).errors.map((error) => error.code)).toEqual(['UNABLE_TO_VOID_TICKET']);
  });
});

describe('booking.cancel con VOID: incierto (ADR-031)', () => {
  it('el volcado Java tampoco llega al mensaje del error ni al de sus warnings (#273)', async () => {
    const description = 'SystemSpecificResults@4d5e6f[messages={MessageCondition@1a2b3c[value=CTP EDITS IN PROGRESS,code=WARN.A]}]';
    const thrown = (await rejection(cancel(router([json(200, { errors: [{ ...pending, description }] })]), voidAll))) as SabreUncertainOutcomeError;

    expect(thrown.message).toContain('END_TRANSACTION_PROBLEM: CTP EDITS IN PROGRESS (WARN.A))');
    expect(thrown.warnings.map((warning) => warning.message)).toEqual(['cancelBooking: WARNING END_TRANSACTION_PROBLEM: CTP EDITS IN PROGRESS (WARN.A)']);
  });

  it('END_TRANSACTION_PROBLEM con VOID lanza incierto, con los boletos anulados que vinieron', async () => {
    const thrown = (await rejection(
      cancel(router([json(200, { voidedTickets: ['0060000000001'], errors: [pending] })]), voidAll),
    )) as SabreUncertainOutcomeError;

    expect(thrown).toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ reason: 'END_TRANSACTION_PROBLEM', operation: 'booking.cancel', confirmationId: 'ABCDEF', retryable: false });
    expect(thrown.tickets).toEqual([{ number: '0060000000001' }]);
    expect(thrown.warnings.map((warning) => warning.code)).toEqual(['END_TRANSACTION_PROBLEM']);
  });

  const unableToVoid = { category: 'CANCELLATION_ERROR', type: 'UNABLE_TO_VOID_TICKET', description: 'Unable to void ticket.' };
  const nothingCancelled = { category: 'WARNING', type: 'NO_ITEMS_CANCELLED', description: 'No items cancelled.' };
  it.each([
    ['con otro error', [pending, unableToVoid], 'UNABLE_TO_VOID_TICKET'],
    ['después de otro error', [unableToVoid, pending], 'UNABLE_TO_VOID_TICKET'],
    ['con NO_ITEMS_CANCELLED', [nothingCancelled, unableToVoid, pending], 'NO_ITEMS_CANCELLED'],
    ['con una categoría que no es WARNING', [{ ...pending, category: 'APPLICATION_ERROR' }], 'END_TRANSACTION_PROBLEM'],
  ])('END_TRANSACTION_PROBLEM %s es incierto, con el SabreBusinessError en cause (#296)', async (_, errors, code) => {
    const thrown = (await rejection(cancel(router([json(200, { errors })]), voidAll))) as SabreUncertainOutcomeError;

    expect(thrown).toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ reason: 'END_TRANSACTION_PROBLEM', operation: 'booking.cancel', confirmationId: 'ABCDEF' });
    expect(thrown.cause).toBeInstanceOf(SabreBusinessError);
    expect(thrown.cause).toMatchObject({ code });
  });

  it('sin otro error, el incierto no trae cause', async () => {
    const thrown = (await rejection(cancel(router([json(200, { errors: [pending] })]), voidAll))) as SabreUncertainOutcomeError;
    expect(thrown.cause).toBeUndefined();
  });

  it('sin VOID, END_TRANSACTION_PROBLEM con otro error sigue saliendo como SabreBusinessError', async () => {
    const thrown = await rejection(cancel(router([json(200, { errors: [pending, unableToVoid] })]), { confirmationId: 'ABCDEF', cancelAll: true }));
    expect(thrown).toBeInstanceOf(SabreBusinessError);
    expect(thrown).toMatchObject({ code: 'UNABLE_TO_VOID_TICKET' });
  });

  it('el mensaje manda a booking.get y al TV, no a tickets.verify (#296)', async () => {
    for (const reply of [json(200, { errors: [pending] }), new Response('oops', { status: 200 }), new TypeError('fetch failed'), json(503, {})]) {
      const thrown = (await rejection(cancel(router([reply]), voidAll))) as SabreUncertainOutcomeError;
      expect(thrown.message).toContain('booking.get');
      expect(thrown.message).toContain('TV');
      expect(thrown.message).not.toContain('tickets.verify');
    }
  });

  it('sin VOID, END_TRANSACTION_PROBLEM sigue siendo un aviso', async () => {
    const result = await cancel(router([json(200, { errors: [pending] })]), { confirmationId: 'ABCDEF', cancelAll: true });
    expect(result.warnings.map((warning) => warning.code)).toEqual(['END_TRANSACTION_PROBLEM']);
  });

  it('un fallo de red con el void mandado da TRANSPORT, sin reintento', async () => {
    const fetch = router([new TypeError('fetch failed')]);
    const thrown = await rejection(cancel(fetch, voidAll));

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'TRANSPORT', operation: 'booking.cancel' });
    expect(serviceCalls(fetch)).toHaveLength(1);
  });

  it('un 503 da GATEWAY_5XX con VOID, y sin VOID sale como SabreGatewayError', async () => {
    await expect(cancel(router([json(503, {})]), voidAll)).rejects.toMatchObject({ reason: 'GATEWAY_5XX' });
    const plain = await rejection(cancel(router([json(503, {})]), { confirmationId: 'ABCDEF', cancelAll: true }));
    expect(plain).toBeInstanceOf(SabreGatewayError);
    expect(plain).not.toBeInstanceOf(SabreUncertainOutcomeError);
  });

  it('un 2xx que no es JSON da UNPARSEABLE', async () => {
    await expect(cancel(router([new Response('oops', { status: 200 })]), voidAll)).rejects.toMatchObject({ reason: 'UNPARSEABLE' });
  });

  it.each([
    ['{}', {}],
    ['[]', []],
    ['solo el eco y el timestamp', { timestamp: '2026-11-13T12:00:00', request: voidAll }],
    ['voidedTickets vacío', { voidedTickets: [] }],
    ['voidedTickets con otra forma', { voidedTickets: [{ number: '0060000000001' }] }],
    ['errors que no es una lista', { errors: { message: 'oops' } }],
    ['errors con textos', { errors: ['oops'] }],
    ['errors sin category ni type', { errors: [{ code: '305', descriptionText: 'oops' }] }],
    ['solo un aviso', { errors: [{ category: 'WARNING', type: 'UNABLE_TO_RETRIEVE_BOOKING' }] }],
  ])('un 200 sin voidedTickets ni errores reconocibles (%s) da UNPARSEABLE, no éxito (#298)', async (_, body) => {
    const thrown = await rejection(cancel(router([json(200, body)]), voidAll));

    expect(thrown).toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ reason: 'UNPARSEABLE', operation: 'booking.cancel', confirmationId: 'ABCDEF', tickets: [], raw: body });
  });

  it('sin voidedTickets y solo con un aviso, el aviso va en warnings (#298)', async () => {
    const errors = [{ category: 'WARNING', type: 'UNABLE_TO_RETRIEVE_BOOKING' }];
    const thrown = (await rejection(cancel(router([json(200, { errors })]), voidAll))) as SabreUncertainOutcomeError;
    expect(thrown.warnings.map((warning) => warning.code)).toEqual(['UNABLE_TO_RETRIEVE_BOOKING']);
  });

  it.each([
    ['un error', [unableToVoid], 'UNABLE_TO_VOID_TICKET'],
    ['NO_ITEMS_CANCELLED', [nothingCancelled, unableToVoid], 'NO_ITEMS_CANCELLED'],
  ])('%s junto con voidedTickets da PARTIALLY_APPLIED, con los anulados y el SabreBusinessError en cause (#298)', async (_, errors, code) => {
    const thrown = (await rejection(cancel(router([json(200, { voidedTickets: ['0060000000001'], errors })]), voidAll))) as SabreUncertainOutcomeError;

    expect(thrown).toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ reason: 'PARTIALLY_APPLIED', operation: 'booking.cancel', confirmationId: 'ABCDEF' });
    expect(thrown.tickets).toEqual([{ number: '0060000000001' }]);
    expect(thrown.cause).toBeInstanceOf(SabreBusinessError);
    expect(thrown.cause).toMatchObject({ code });
  });

  it('voidedTickets con un aviso sigue siendo éxito', async () => {
    const errors = [{ category: 'WARNING', type: 'UNABLE_TO_RETRIEVE_BOOKING' }];
    const result = await cancel(router([json(200, { voidedTickets: ['0060000000001'], errors })]), voidAll);
    expect(result.voidedTickets).toEqual(['0060000000001']);
    expect(result.warnings.map((warning) => warning.code)).toEqual(['UNABLE_TO_RETRIEVE_BOOKING']);
  });

  const timeout = { category: 'APPLICATION_ERROR', type: 'INTERNAL_SERVER_TIMEOUT', description: 'The service exceeded its processing time.' };
  it.each([
    ['solo', { errors: [timeout] }, [], 'INTERNAL_SERVER_TIMEOUT'],
    ['con NO_ITEMS_CANCELLED', { errors: [nothingCancelled, timeout] }, [], 'NO_ITEMS_CANCELLED'],
    ['con voidedTickets', { voidedTickets: ['0060000000001'], errors: [timeout] }, [{ number: '0060000000001' }], 'INTERNAL_SERVER_TIMEOUT'],
  ])('INTERNAL_SERVER_TIMEOUT %s da incierto con esa reason (#298)', async (_, body, tickets, code) => {
    const thrown = (await rejection(cancel(router([json(200, body)]), voidAll))) as SabreUncertainOutcomeError;

    expect(thrown).toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ reason: 'INTERNAL_SERVER_TIMEOUT', operation: 'booking.cancel', tickets });
    expect(thrown.cause).toMatchObject({ name: 'SabreBusinessError', code });
  });

  const error = (category: string, type: string, description = 'oops') => ({ category, type, description });
  const slowDown = error(
    'APPLICATION_ERROR',
    'SYSTEM_SLOW_DOWN',
    'Operation aborted due to system slow down. VOID operation can be potentially partially completed. Please verify ticket(s) status.',
  );

  it.each([
    ['NO_ITEMS_CANCELLED', [nothingCancelled], 'NO_ITEMS_CANCELLED'],
    ['NO_ITEMS_CANCELLED con DOWNLINE_SERVICE_ERROR', [error('APPLICATION_ERROR', 'DOWNLINE_SERVICE_ERROR'), nothingCancelled], 'NO_ITEMS_CANCELLED'],
    ['NO_TICKETS_VOIDED', [error('APPLICATION_ERROR', 'NO_TICKETS_VOIDED')], 'NO_TICKETS_VOIDED'],
    ['NO_TICKETS_VOIDED como aviso', [error('WARNING', 'NO_TICKETS_VOIDED')], 'NO_TICKETS_VOIDED'],
    ['BAD_REQUEST', [error('BAD_REQUEST', 'CANCEL_DATA_MISSING')], 'CANCEL_DATA_MISSING'],
    ['RESOURCE_NOT_FOUND', [error('RESOURCE_NOT_FOUND', 'BOOKING_NOT_FOUND')], 'BOOKING_NOT_FOUND'],
    ['RESOURCE_NOT_FOUND con un aviso', [error('RESOURCE_NOT_FOUND', 'TICKET_NOT_FOUND'), error('WARNING', 'CLOSE_SESSION_WARNING')], 'TICKET_NOT_FOUND'],
  ])('sin voidedTickets, %s es un rechazo: SabreBusinessError (#298, Q-155)', async (_, errors, code) => {
    const thrown = await rejection(cancel(router([json(200, { errors })]), voidAll));
    expect(thrown).toBeInstanceOf(SabreBusinessError);
    expect(thrown).toMatchObject({ code });
  });

  it.each([
    ['UNABLE_TO_VOID_TICKET', [unableToVoid], 'UNPARSEABLE', 'UNABLE_TO_VOID_TICKET'],
    ['UNABLE_TO_CANCEL', [error('CANCELLATION_ERROR', 'UNABLE_TO_CANCEL')], 'UNPARSEABLE', 'UNABLE_TO_CANCEL'],
    ['INTERNAL_PROCESSING_TIMEOUT', [error('APPLICATION_ERROR', 'INTERNAL_PROCESSING_TIMEOUT')], 'UNPARSEABLE', 'INTERNAL_PROCESSING_TIMEOUT'],
    ['DOWNLINE_SERVICE_ERROR', [error('APPLICATION_ERROR', 'DOWNLINE_SERVICE_ERROR')], 'DOWNLINE_SERVICE_ERROR', 'DOWNLINE_SERVICE_ERROR'],
    ['uno de validación con otro que no lo es', [error('BAD_REQUEST', 'CANCEL_DATA_MISSING'), unableToVoid], 'UNPARSEABLE', 'CANCEL_DATA_MISSING'],
    ['una categoría que la regla no nombra', [error('INVALID_DATA', 'SEGMENT_NOT_FOUND')], 'UNPARSEABLE', 'SEGMENT_NOT_FOUND'],
    ['SYSTEM_SLOW_DOWN', [slowDown], 'UNPARSEABLE', 'SYSTEM_SLOW_DOWN'],
    [
      'SYSTEM_SLOW_DOWN sin «partially completed»',
      [{ ...slowDown, description: 'Operation aborted due to system slow down.' }],
      'UNPARSEABLE',
      'SYSTEM_SLOW_DOWN',
    ],
    ['SYSTEM_SLOW_DOWN como aviso', [{ ...slowDown, category: 'WARNING' }], 'UNPARSEABLE', 'SYSTEM_SLOW_DOWN'],
    ['SYSTEM_SLOW_DOWN con NO_ITEMS_CANCELLED', [nothingCancelled, slowDown], 'UNPARSEABLE', 'SYSTEM_SLOW_DOWN'],
    ['SYSTEM_SLOW_DOWN con uno de validación', [error('BAD_REQUEST', 'CANCEL_DATA_MISSING'), slowDown], 'UNPARSEABLE', 'SYSTEM_SLOW_DOWN'],
    [
      'BAD_REQUEST con un aviso DOWNLINE_SERVICE_ERROR',
      [error('BAD_REQUEST', 'CANCEL_DATA_MISSING'), error('WARNING', 'DOWNLINE_SERVICE_ERROR')],
      'DOWNLINE_SERVICE_ERROR',
      'CANCEL_DATA_MISSING',
    ],
    [
      'TICKET_NOT_FOUND con un aviso UNABLE_TO_CANCEL',
      [error('RESOURCE_NOT_FOUND', 'TICKET_NOT_FOUND'), error('WARNING', 'UNABLE_TO_CANCEL')],
      'UNPARSEABLE',
      'TICKET_NOT_FOUND',
    ],
    [
      'TICKET_NOT_FOUND con un aviso INTERNAL_PROCESSING_TIMEOUT',
      [error('RESOURCE_NOT_FOUND', 'TICKET_NOT_FOUND'), error('WARNING', 'INTERNAL_PROCESSING_TIMEOUT')],
      'UNPARSEABLE',
      'TICKET_NOT_FOUND',
    ],
    ['uno de validación con un elemento que no es un objeto', [error('BAD_REQUEST', 'CANCEL_DATA_MISSING'), 'texto'], 'UNPARSEABLE', 'CANCEL_DATA_MISSING'],
    ['NO_ITEMS_CANCELLED con un elemento que no es un objeto', [nothingCancelled, null], 'UNPARSEABLE', 'NO_ITEMS_CANCELLED'],
    ['NO_ITEMS_CANCELLED con un elemento sin type ni category', [nothingCancelled, {}], 'UNPARSEABLE', 'NO_ITEMS_CANCELLED'],
  ])('sin voidedTickets, %s es incierto, con el SabreBusinessError en cause (#298, Q-155)', async (_, errors, reason, code) => {
    const thrown = (await rejection(cancel(router([json(200, { errors })]), voidAll))) as SabreUncertainOutcomeError;
    expect(thrown).toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ reason, operation: 'booking.cancel', confirmationId: 'ABCDEF', tickets: [] });
    expect(thrown.cause).toBeInstanceOf(SabreBusinessError);
    expect(thrown.cause).toMatchObject({ code });
  });

  it('con SYSTEM_SLOW_DOWN, los demás errores y avisos siguen en el cause (#298)', async () => {
    const errors = [nothingCancelled, error('WARNING', 'CLOSE_SESSION_WARNING'), unableToVoid, slowDown];
    const thrown = (await rejection(cancel(router([json(200, { errors })]), voidAll))) as SabreUncertainOutcomeError;
    expect(thrown.cause).toMatchObject({
      code: 'SYSTEM_SLOW_DOWN',
      errors: [{ code: 'NO_ITEMS_CANCELLED' }, { code: 'UNABLE_TO_VOID_TICKET' }],
      warnings: [{ code: 'CLOSE_SESSION_WARNING' }],
    });
  });

  it.each([
    ['una lista de objetos', [{ number: '0060000000001' }]],
    ['un texto', '0060000000001'],
    ['un objeto', { number: '0060000000001' }],
  ])('voidedTickets con otra forma (%s) nunca es un rechazo (#298)', async (_, voidedTickets) => {
    for (const item of [error('BAD_REQUEST', 'CANCEL_DATA_MISSING'), nothingCancelled]) {
      const thrown = (await rejection(cancel(router([json(200, { voidedTickets, errors: [item] })]), voidAll))) as SabreUncertainOutcomeError;
      expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'UNPARSEABLE', cause: { name: 'SabreBusinessError', code: item.type } });
    }
  });

  it.each([[[]], [null]])('voidedTickets vacío (%j) no impide el rechazo (#298)', async (voidedTickets) => {
    const thrown = await rejection(cancel(router([json(200, { voidedTickets, errors: [nothingCancelled] })]), voidAll));
    expect(thrown).toBeInstanceOf(SabreBusinessError);
  });

  it.each(['APPLICATION_ERROR', 'WARNING'])('SYSTEM_SLOW_DOWN (%s) con voidedTickets da PARTIALLY_APPLIED, nunca éxito (#298, Q-155)', async (category) => {
    const body = { voidedTickets: ['0060000000001'], errors: [{ ...slowDown, category }] };
    await expect(cancel(router([json(200, body)]), voidAll)).rejects.toMatchObject({ reason: 'PARTIALLY_APPLIED', tickets: [{ number: '0060000000001' }] });
  });

  it('UNABLE_TO_VOID_TICKET solo es rechazo si se pidió un solo boleto por número, sea error o aviso (Q-155)', () => {
    for (const category of ['CANCELLATION_ERROR', 'WARNING']) {
      const items = [{ ...unableToVoid, category }];
      expect(voidFailureOutcome(items, { singleTicket: true })).toBe('rejected');
      expect(voidFailureOutcome(items)).toBe('UNPARSEABLE');
    }
    expect(voidFailureOutcome([unableToVoid, slowDown], { singleTicket: true })).toBe('UNPARSEABLE');
  });

  it('sin VOID no cambia: un 200 sin boletos es éxito, y INTERNAL_SERVER_TIMEOUT es SabreBusinessError (#298)', async () => {
    const plain = { confirmationId: 'ABCDEF', cancelAll: true };
    await expect(cancel(router([json(200, {})]), plain)).resolves.toEqual({ warnings: [] });
    const thrown = await rejection(cancel(router([json(200, { errors: [timeout] })]), plain));
    expect(thrown).toBeInstanceOf(SabreBusinessError);
  });

  it('un abort con el void mandado da ABORTED; el onRawRequest del consumidor se sigue llamando', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError');
    const operations: string[] = [];
    const thrown = await rejection(cancel(router([abort]), voidAll, { onRawRequest: (raw: { operation: string }) => operations.push(raw.operation) }));

    expect(thrown).toMatchObject({ reason: 'ABORTED' });
    expect((thrown as Error).cause).toBe(abort);
    expect(operations).toEqual(['booking.cancel']);
  });
});

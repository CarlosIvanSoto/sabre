// sabre.tickets.void (#237, ADR-031) contra las respuestas de Void Flight Tickets grabadas en CERT (#231).
import { describe, expect, it, vi } from 'vitest';
import { Sabre, SabreBusinessError, SabreGatewayError, SabreUncertainOutcomeError, type VoidTicketsOptions, type VoidTicketsRequest } from '../src/index.js';
import invalidFlags from './fixtures/w4.sandbox-issued-void-flight-tickets-invalid-flags.json';
import ok from './fixtures/w4.sandbox-issued-void-flight-tickets-ok.json';
import { config, json } from './helpers.js';

const NUMBER = '0060000000001';
const OTHER = '0060000000002';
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
const voidWith = (fetch: ReturnType<typeof router>, request: VoidTicketsRequest = { tickets: [NUMBER] }, options?: VoidTicketsOptions) =>
  new Sabre(config({ fetch })).tickets.void(request, options);

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => expect.fail('se esperaba un error'),
    (error: unknown) => error,
  );
}

const unable = (category: string) => ({ category, type: 'UNABLE_TO_VOID_TICKET', description: 'Unable to void ticket.' });
const nothingVoided = { category: 'WARNING', type: 'NO_TICKETS_VOIDED', description: 'No tickets voided' };
const pending = { category: 'WARNING', type: 'END_TRANSACTION_PROBLEM', description: 'Confirmation is pending. Redisplay the booking' };

describe('tickets.void: éxito', () => {
  it('el void grabado en CERT devuelve voidedTickets y manda el request tal cual', async () => {
    const fetch = router([json(ok.response.status, ok.response.body)]);
    const result = await voidWith(fetch, ok.request);

    expect(result).toEqual({ ...ok.response.body, status: 'voided', warnings: [] });
    expect(result.voidedTickets).toEqual([NUMBER]);
    const calls = serviceCalls(fetch);
    expect(calls).toHaveLength(1);
    expect(new URL(String(calls[0]![0])).pathname).toBe('/v1/trip/orders/voidFlightTickets');
    expect(JSON.parse(String(calls[0]![1]!.body))).toEqual(ok.request);
  });

  it('por confirmationId, con sus opciones', async () => {
    const fetch = router([json(200, { voidedTickets: [NUMBER, OTHER] })]);
    const request: VoidTicketsRequest = {
      confirmationId: 'ABCDEF',
      targetPcc: 'P8X1',
      receivedFrom: 'TEST',
      errorHandlingPolicy: 'HALT_ON_ERROR',
      notification: { email: 'DEFAULT' },
    };
    await expect(voidWith(fetch, request)).resolves.toMatchObject({ voidedTickets: [NUMBER, OTHER] });
    expect(JSON.parse(String(serviceCalls(fetch)[0]![1]!.body))).toEqual(request);
  });

  it('ALLOW_PARTIAL_CANCEL: los anulados, y el que no se pudo como aviso', async () => {
    const result = await voidWith(router([json(200, { voidedTickets: [NUMBER], errors: [unable('WARNING')] })]), {
      tickets: [NUMBER, OTHER],
      errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL',
    });

    expect(result.status).toBe('partial');
    expect(result.voidedTickets).toEqual([NUMBER]);
    expect(result.warnings.map((warning) => [warning.service, warning.code])).toEqual([['voidFlightTickets', 'UNABLE_TO_VOID_TICKET']]);
    expect(result).not.toHaveProperty('errors');
  });
});

describe('tickets.void: status', () => {
  const partial = { errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL' } as const;
  it.each<[string, VoidTicketsRequest, unknown, 'voided' | 'partial']>([
    ['todos, con HALT_ON_ERROR', { tickets: [NUMBER, OTHER] }, { voidedTickets: [OTHER, NUMBER] }, 'voided'],
    ['todos, con ALLOW_PARTIAL_CANCEL', { tickets: [NUMBER, OTHER], ...partial }, { voidedTickets: [NUMBER, OTHER] }, 'voided'],
    ['un faltante sin aviso', { tickets: [NUMBER, OTHER], ...partial }, { voidedTickets: [NUMBER] }, 'partial'],
    ['todos, pero con UNABLE_TO_VOID_TICKET', { tickets: [NUMBER], ...partial }, { voidedTickets: [NUMBER], errors: [unable('WARNING')] }, 'partial'],
    ['otro número que el pedido', { tickets: [NUMBER], ...partial }, { voidedTickets: [OTHER] }, 'partial'],
    ['sufijo /NN en el request', { tickets: [`${NUMBER}/01`] }, { voidedTickets: [NUMBER] }, 'voided'],
    ['guion en la respuesta', { tickets: [NUMBER] }, { voidedTickets: ['006-0000000001'] }, 'voided'],
    ['por confirmationId, sin avisos', { confirmationId: 'ABCDEF', ...partial }, { voidedTickets: [NUMBER] }, 'voided'],
    [
      'por confirmationId, con UNABLE_TO_VOID_TICKET',
      { confirmationId: 'ABCDEF', ...partial },
      { voidedTickets: [NUMBER], errors: [unable('WARNING')] },
      'partial',
    ],
  ])('%s', async (_label, request, body, status) => {
    await expect(voidWith(router([json(200, body)]), request)).resolves.toMatchObject({ status });
  });
});

describe('tickets.void: validación local, sin red', () => {
  it.each<[string, unknown, VoidTicketsOptions | undefined, string]>([
    ['tickets con confirmationId', { tickets: [NUMBER], confirmationId: 'ABCDEF' }, undefined, 'cannot combine'],
    ['un request null', null, undefined, 'expects'],
    ['ni tickets ni confirmationId', {}, undefined, 'expects'],
    ['confirmationId vacío', { confirmationId: '' }, undefined, 'expects'],
    ['tickets vacío', { tickets: [] }, undefined, '1 to 12'],
    ['13 boletos', { tickets: Array.from({ length: 13 }, () => NUMBER) }, undefined, '1 to 12'],
    ['tickets que no es lista', { tickets: NUMBER }, undefined, '1 to 12'],
    ['número con guion', { tickets: ['006-0000000001'] }, undefined, '13 characters'],
    ['un boleto repetido', { tickets: [NUMBER, OTHER, NUMBER] }, undefined, 'repeated'],
    ['el mismo boleto con y sin sufijo', { tickets: [NUMBER, `${NUMBER}/01`] }, undefined, 'repeated'],
    ['el mismo boleto con dos sufijos', { tickets: [`${NUMBER}/01`, `${NUMBER}/02`] }, undefined, 'same 13 characters'],
    ['retry', { tickets: [NUMBER] }, { retry: { maxRetries: 1 } }, 'is never retried'],
  ])('%s lanza TypeError', async (_label, request, options, message) => {
    const fetch = router([]);
    const thrown = await rejection(voidWith(fetch, request as VoidTicketsRequest, options));
    expect(thrown).toBeInstanceOf(TypeError);
    expect((thrown as Error).message).toContain(message);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('el tipo no deja combinar tickets con confirmationId', () => {
    // @ts-expect-error son excluyentes
    const both: VoidTicketsRequest = { tickets: [NUMBER], confirmationId: 'ABCDEF' };
    expect(both).toBeDefined();
  });
});

describe('tickets.void: no anulado', () => {
  it('NO_TICKETS_VOIDED con HTTP 200 (CERT) es un fallo, aunque llegue como WARNING', async () => {
    const thrown = (await rejection(voidWith(router([json(invalidFlags.response.status, invalidFlags.response.body)])))) as SabreBusinessError;

    expect(thrown).toBeInstanceOf(SabreBusinessError);
    expect(thrown).toMatchObject({ service: 'voidFlightTickets', code: 'NO_TICKETS_VOIDED', retryable: false, warnings: [] });
    expect(thrown.errors.map((error) => error.code)).toEqual(['INVALID_FLAGS_COMBINATION']);
  });

  it('NO_TICKETS_VOIDED solo, sin otro error, también lanza', async () => {
    await expect(voidWith(router([json(200, { errors: [nothingVoided] })]))).rejects.toMatchObject({ name: 'SabreBusinessError', code: 'NO_TICKETS_VOIDED' });
  });

  it.each(['CANCELLATION_ERROR', 'WARNING'])('UNABLE_TO_VOID_TICKET (%s) con un solo boleto lanza SabreBusinessError', async (category) => {
    const thrown = await rejection(voidWith(router([json(200, { errors: [unable(category)] })])));
    expect(thrown).toMatchObject({ name: 'SabreBusinessError', code: 'UNABLE_TO_VOID_TICKET', warnings: [] });
  });

  it.each<[string, VoidTicketsRequest, unknown[], string]>([
    ['NO_TICKETS_VOIDED con varios boletos: niega el void', { tickets: [NUMBER, OTHER] }, [nothingVoided, unable('CANCELLATION_ERROR')], 'NO_TICKETS_VOIDED'],
    ['un error que no es de un boleto', { confirmationId: 'ABCDEF' }, [{ category: 'BAD_REQUEST', type: 'BOOKING_NOT_FOUND' }], 'BOOKING_NOT_FOUND'],
  ])('%s lanza SabreBusinessError', async (_label, request, errors, code) => {
    await expect(voidWith(router([json(200, { errors })]), request)).rejects.toMatchObject({ name: 'SabreBusinessError', code });
  });

  it('un 400 sale como SabreGatewayError', async () => {
    const thrown = await rejection(voidWith(router([json(400, {})])));
    expect(thrown).toBeInstanceOf(SabreGatewayError);
    expect(thrown).toMatchObject({ status: 400 });
  });
});

describe('tickets.void: incierto (ADR-031)', () => {
  it.each<[string, () => Response | Error, string]>([
    ['un network failure', () => new TypeError('fetch failed'), 'TRANSPORT'],
    ['un 500', () => json(500, {}), 'GATEWAY_5XX'],
    ['un 503', () => json(503, {}), 'GATEWAY_5XX'],
    ['un 504', () => json(504, {}), 'GATEWAY_5XX'],
    ['un 520 de un proxy', () => json(520, {}), 'GATEWAY_5XX'],
    ['un 2xx que no es JSON', () => new Response('oops', { status: 200 }), 'UNPARSEABLE'],
    ['un 2xx sin voidedTickets ni errores', () => json(200, {}), 'UNPARSEABLE'],
    ['END_TRANSACTION_PROBLEM', () => json(200, { voidedTickets: [NUMBER], errors: [pending] }), 'END_TRANSACTION_PROBLEM'],
  ])('%s da incierto, sin reintento aunque el cliente reintente', async (_label, reply, reason) => {
    const fetch = router([reply()]);
    const sabre = new Sabre(config({ fetch, retry: { maxRetries: 3 } }));
    const thrown = await rejection(sabre.tickets.void({ confirmationId: 'ABCDEF' }));

    expect(thrown).toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ reason, operation: 'tickets.void', confirmationId: 'ABCDEF', retryable: false });
    expect(serviceCalls(fetch)).toHaveLength(1);
  });

  it('un error junto con voidedTickets da PARTIALLY_APPLIED: no se pierden los ya anulados', async () => {
    const body = { voidedTickets: [NUMBER], errors: [unable('CANCELLATION_ERROR')] };
    const thrown = (await rejection(voidWith(router([json(200, body)]), { tickets: [NUMBER, OTHER] }))) as SabreUncertainOutcomeError;

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'PARTIALLY_APPLIED', tickets: [{ number: NUMBER }], raw: body });
    expect(thrown.cause).toMatchObject({ name: 'SabreBusinessError', code: 'UNABLE_TO_VOID_TICKET' });
  });

  it.each<[string, unknown[], string[], string]>([
    ['con UNABLE_TO_VOID_TICKET fatal', [unable('CANCELLATION_ERROR'), pending], [], 'UNABLE_TO_VOID_TICKET'],
    ['con NO_TICKETS_VOIDED', [nothingVoided, pending], [], 'NO_TICKETS_VOIDED'],
    ['con una categoría que no es WARNING', [{ ...pending, category: 'APPLICATION_ERROR' }], [], 'END_TRANSACTION_PROBLEM'],
    ['con un error y voidedTickets', [unable('CANCELLATION_ERROR'), pending], [NUMBER], 'UNABLE_TO_VOID_TICKET'],
  ])('END_TRANSACTION_PROBLEM %s sigue siendo incierto, con el error en cause', async (_label, errors, voidedTickets, code) => {
    const thrown = (await rejection(voidWith(router([json(200, { voidedTickets, errors })])))) as SabreUncertainOutcomeError;

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'END_TRANSACTION_PROBLEM', operation: 'tickets.void' });
    expect(thrown.tickets).toEqual(voidedTickets.map((number) => ({ number })));
    expect(thrown.cause).toBeInstanceOf(SabreBusinessError);
    expect(thrown.cause).toMatchObject({ code });
  });

  it('END_TRANSACTION_PROBLEM solo, como aviso, no lleva cause', async () => {
    const thrown = (await rejection(voidWith(router([json(200, { errors: [pending] })])))) as SabreUncertainOutcomeError;
    expect(thrown.cause).toBeUndefined();
  });

  it('un 2xx sin voidedTickets y solo con avisos lo dice en el mensaje', async () => {
    const other = { category: 'WARNING', type: 'OTHER_WARNING', description: 'Other' };
    const thrown = (await rejection(voidWith(router([json(200, { errors: [other] })])))) as SabreUncertainOutcomeError;
    expect(thrown.reason).toBe('UNPARSEABLE');
    expect(thrown.message).toContain('without readable voidedTickets, with OTHER_WARNING');
    expect(thrown.cause).toBeUndefined();
    expect(thrown.warnings.map((warning) => warning.code)).toEqual(['OTHER_WARNING']);
  });

  it.each<[string, VoidTicketsRequest, string]>([
    ['varios tickets', { tickets: [NUMBER, OTHER] }, 'CANCELLATION_ERROR'],
    ['confirmationId', { confirmationId: 'ABCDEF' }, 'CANCELLATION_ERROR'],
    ['varios tickets y ALLOW_PARTIAL_CANCEL', { tickets: [NUMBER, OTHER], errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL' }, 'WARNING'],
  ])('UNABLE_TO_VOID_TICKET sin voidedTickets, con %s: los anteriores pudieron anularse', async (_label, request, category) => {
    const thrown = (await rejection(voidWith(router([json(200, { errors: [unable(category)] })]), request))) as SabreUncertainOutcomeError;
    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'UNPARSEABLE', tickets: [] });
    expect(thrown.cause).toMatchObject({ name: 'SabreBusinessError', code: 'UNABLE_TO_VOID_TICKET' });
  });

  it.each<[string, VoidTicketsRequest, unknown]>([
    ['sin aviso', { tickets: [NUMBER, OTHER] }, { voidedTickets: [NUMBER] }],
    [
      'con UNABLE_TO_VOID_TICKET como aviso',
      { tickets: [NUMBER, OTHER], errorHandlingPolicy: 'HALT_ON_ERROR' },
      { voidedTickets: [NUMBER], errors: [unable('WARNING')] },
    ],
    ['con el aviso, aunque estén todos', { tickets: [NUMBER] }, { voidedTickets: [NUMBER], errors: [unable('WARNING')] }],
    ['por confirmationId, con el aviso', { confirmationId: 'ABCDEF' }, { voidedTickets: [NUMBER], errors: [unable('WARNING')] }],
  ])('HALT_ON_ERROR con un faltante, %s: PARTIALLY_APPLIED', async (_label, request, body) => {
    await expect(voidWith(router([json(200, body)]), request)).rejects.toMatchObject({
      name: 'SabreUncertainOutcomeError',
      reason: 'PARTIALLY_APPLIED',
      tickets: [{ number: NUMBER }],
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['solo', {}],
    ['con voidedTickets', { voidedTickets: [NUMBER] }],
  ])('INTERNAL_SERVER_TIMEOUT en un 200, %s, es incierto', async (_label, extra) => {
    const errors = [{ category: 'APPLICATION_ERROR', type: 'INTERNAL_SERVER_TIMEOUT', description: 'timed out' }];
    const thrown = (await rejection(voidWith(router([json(200, { ...extra, errors })])))) as SabreUncertainOutcomeError;
    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'INTERNAL_SERVER_TIMEOUT' });
    expect(thrown.cause).toMatchObject({ code: 'INTERNAL_SERVER_TIMEOUT' });
  });

  it.each<[string, VoidTicketsRequest, Record<string, unknown>, unknown[], string | undefined]>([
    ['por confirmationId, con voidedTickets', { confirmationId: 'ABCDEF' }, { voidedTickets: [NUMBER] }, [], undefined],
    ['por tickets, con un faltante', { tickets: [NUMBER, OTHER] }, { voidedTickets: [NUMBER] }, [], undefined],
    ['un solo boleto, con UNABLE_TO_VOID_TICKET', { tickets: [NUMBER] }, {}, [unable('WARNING')], 'UNABLE_TO_VOID_TICKET'],
  ])('INTERNAL_SERVER_TIMEOUT como WARNING con ALLOW_PARTIAL_CANCEL, %s, es incierto', async (_label, request, extra, others, cause) => {
    const errors = [{ category: 'WARNING', type: 'INTERNAL_SERVER_TIMEOUT', description: 'timed out' }, ...others];
    const response = json(200, { ...extra, errors });
    const thrown = (await rejection(voidWith(router([response]), { ...request, errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL' }))) as SabreUncertainOutcomeError;
    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'INTERNAL_SERVER_TIMEOUT' });
    expect(thrown.warnings.map((warning) => warning.code)).toEqual(['INTERNAL_SERVER_TIMEOUT', ...(cause === undefined ? [] : [cause])]);
    expect((thrown.cause as SabreBusinessError | undefined)?.code).toBe(cause);
  });

  it.each<[string, () => Response | Error]>([
    ['una respuesta 200', () => json(200, {})],
    ['un fallo en vuelo', () => json(503, {})],
  ])('requestedTickets trae los boletos pedidos tras %s, y no existe por confirmationId', async (_label, reply) => {
    const byTickets = await rejection(voidWith(router([reply()]), { tickets: [NUMBER, OTHER] }));
    expect(byTickets).toMatchObject({ confirmationId: '', requestedTickets: [NUMBER, OTHER] });
    const byBooking = await rejection(voidWith(router([reply()]), { confirmationId: 'ABCDEF' }));
    expect(byBooking).toMatchObject({ confirmationId: 'ABCDEF' });
    expect((byBooking as SabreUncertainOutcomeError).requestedTickets).toBeUndefined();
  });

  it.each<[string, () => AbortSignal]>([
    ['AbortSignal.timeout', () => AbortSignal.timeout(5)],
    [
      'un motivo propio',
      () => {
        const c = new AbortController();
        setTimeout(() => c.abort(new Error('deadline')), 5);
        return c.signal;
      },
    ],
  ])('%s con el void mandado da ABORTED, con el motivo en cause', async (_label, makeSignal) => {
    const signal = makeSignal();
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      if (String(input).includes('/auth/token')) return token();
      return new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)));
    });
    const thrown = await rejection(new Sabre(config({ fetch })).tickets.void({ tickets: [NUMBER] }, { signal }));
    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'ABORTED' });
    expect((thrown as Error).cause).toBe(signal.reason);
  });

  it('un signal ya abortado se propaga tal cual y no manda el void', async () => {
    const fetch = router([]);
    const reason = new Error('antes');
    expect(await rejection(voidWith(fetch, undefined, { signal: AbortSignal.abort(reason) }))).toBe(reason);
    expect(serviceCalls(fetch)).toHaveLength(0);
  });

  it('la conexión cortada al leer el cuerpo da TRANSPORT', async () => {
    const cut = new TypeError('terminated');
    const response = new Response(new ReadableStream({ start: (controller) => controller.error(cut) }), { status: 200 });
    await expect(voidWith(router([response]))).rejects.toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'TRANSPORT', cause: cut });
  });

  it('por tickets, confirmationId va vacío; el volcado Java no llega al mensaje', async () => {
    const description = 'SystemSpecificResults@4d5e6f[messages={MessageCondition@1a2b3c[value=CTP EDITS IN PROGRESS,code=WARN.A]}]';
    const thrown = (await rejection(voidWith(router([json(200, { errors: [{ ...pending, description }] })])))) as SabreUncertainOutcomeError;

    expect(thrown.confirmationId).toBe('');
    expect(thrown.message).toContain('CTP EDITS IN PROGRESS (WARN.A)');
    expect(thrown.warnings.map((warning) => warning.message)).toEqual(['voidFlightTickets: WARNING END_TRANSACTION_PROBLEM: CTP EDITS IN PROGRESS (WARN.A)']);
  });

  it('un abort con el void mandado da ABORTED, y los hooks del consumidor se llaman', async () => {
    const abort = new DOMException('The operation was aborted.', 'AbortError');
    const operations: string[] = [];
    const thrown = await rejection(voidWith(router([abort]), undefined, { onRawRequest: (raw) => operations.push(raw.operation) }));

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'ABORTED' });
    expect((thrown as Error).cause).toBe(abort);
    expect(operations).toEqual(['tickets.void']);
  });

  it.each([401, 503])('un %i al pedir el token sale tal cual: el void no salió (Q-156)', async (status) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json(status, { error: 'invalid_client' }));
    const thrown = await rejection(new Sabre(config({ fetch })).tickets.void({ tickets: [NUMBER] }));
    expect(thrown).toBeInstanceOf(SabreGatewayError);
    expect(thrown).toMatchObject({ status });
  });

  it('un 401 del gateway se reintenta una vez con un token nuevo: no llegó al proveedor', async () => {
    const fetch = router([json(401, {}), json(ok.response.status, ok.response.body)]);
    await expect(voidWith(fetch)).resolves.toMatchObject({ voidedTickets: [NUMBER] });
    expect(serviceCalls(fetch)).toHaveLength(2);
  });
});

describe('tickets.void: qué cuenta como rechazo en un 200 sin voidedTickets (ADR-031, Q-155)', () => {
  const ONE: VoidTicketsRequest = { tickets: [NUMBER] };
  const SEVERAL: VoidTicketsRequest = { tickets: [NUMBER, OTHER] };
  const BOOKING: VoidTicketsRequest = { confirmationId: 'ABCDEF' };
  const item = (type: string, category = 'APPLICATION_ERROR') => ({ category, type, description: type });

  it.each<[string, VoidTicketsRequest, unknown[], string]>([
    ['NO_TICKETS_VOIDED por localizador, con UNABLE_TO_VOID_TICKET', BOOKING, [unable('CANCELLATION_ERROR'), nothingVoided], 'NO_TICKETS_VOIDED'],
    ['NO_ITEMS_CANCELLED', SEVERAL, [item('NO_ITEMS_CANCELLED', 'WARNING')], 'NO_ITEMS_CANCELLED'],
    ['NO_TICKETS_VOIDED con DOWNLINE_SERVICE_ERROR', SEVERAL, [item('DOWNLINE_SERVICE_ERROR'), nothingVoided], 'NO_TICKETS_VOIDED'],
    ['BAD_REQUEST con varios boletos', SEVERAL, [item('INVALID_VALUE', 'BAD_REQUEST')], 'INVALID_VALUE'],
    ['RESOURCE_NOT_FOUND por localizador', BOOKING, [item('BOOKING_NOT_FOUND', 'RESOURCE_NOT_FOUND')], 'BOOKING_NOT_FOUND'],
    ['BAD_REQUEST con CLOSE_SESSION_WARNING', BOOKING, [item('INVALID_VALUE', 'BAD_REQUEST'), item('CLOSE_SESSION_WARNING', 'WARNING')], 'INVALID_VALUE'],
    ['UNABLE_TO_VOID_TICKET con un solo boleto', ONE, [unable('CANCELLATION_ERROR')], 'UNABLE_TO_VOID_TICKET'],
  ])('rechazo: %s', async (_label, request, errors, code) => {
    await expect(voidWith(router([json(200, { errors })]), request)).rejects.toMatchObject({ name: 'SabreBusinessError', code });
  });

  it.each<[string, VoidTicketsRequest, unknown, string, string | undefined]>([
    [
      'DOWNLINE_SERVICE_ERROR, aunque sea un solo boleto',
      ONE,
      { errors: [item('DOWNLINE_SERVICE_ERROR')] },
      'DOWNLINE_SERVICE_ERROR',
      'DOWNLINE_SERVICE_ERROR',
    ],
    ['DOWNLINE_SERVICE_ERROR como aviso', ONE, { errors: [item('DOWNLINE_SERVICE_ERROR', 'WARNING')] }, 'DOWNLINE_SERVICE_ERROR', undefined],
    [
      'UNABLE_TO_VOID_TICKET de un solo boleto junto con DOWNLINE_SERVICE_ERROR',
      ONE,
      { errors: [unable('CANCELLATION_ERROR'), item('DOWNLINE_SERVICE_ERROR')] },
      'DOWNLINE_SERVICE_ERROR',
      'UNABLE_TO_VOID_TICKET',
    ],
    ['otro error de aplicación', ONE, { errors: [item('UNKNOWN_FAILURE')] }, 'UNPARSEABLE', 'UNKNOWN_FAILURE'],
    [
      'una validación junto con un aviso que puede ser un fallo',
      SEVERAL,
      { errors: [item('INVALID_VALUE', 'BAD_REQUEST'), item('OTHER_WARNING', 'WARNING')] },
      'UNPARSEABLE',
      'INVALID_VALUE',
    ],
    ['UNABLE_TO_VOID_TICKET de un solo boleto por localizador', BOOKING, { errors: [unable('CANCELLATION_ERROR')] }, 'UNPARSEABLE', 'UNABLE_TO_VOID_TICKET'],
    ['NO_TICKETS_VOIDED con un voidedTickets ilegible', ONE, { voidedTickets: 'x', errors: [nothingVoided] }, 'UNPARSEABLE', 'NO_TICKETS_VOIDED'],
    [
      'UNABLE_TO_VOID_TICKET de un solo boleto con algo ilegible en errors',
      ONE,
      { errors: [unable('CANCELLATION_ERROR'), null] },
      'UNPARSEABLE',
      'UNABLE_TO_VOID_TICKET',
    ],
  ])('incierto: %s', async (_label, request, body, reason, cause) => {
    const thrown = (await rejection(voidWith(router([json(200, body)]), request))) as SabreUncertainOutcomeError;
    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason, operation: 'tickets.void', tickets: [], raw: body });
    expect((thrown.cause as SabreBusinessError | undefined)?.code).toBe(cause);
  });

  it.each<[string, VoidTicketsRequest, Record<string, unknown>, string]>([
    ['solo', ONE, { errors: [item('SYSTEM_SLOW_DOWN')] }, 'UNPARSEABLE'],
    ['como aviso', ONE, { errors: [item('SYSTEM_SLOW_DOWN', 'WARNING')] }, 'UNPARSEABLE'],
    ['con NO_TICKETS_VOIDED', ONE, { errors: [nothingVoided, item('SYSTEM_SLOW_DOWN')] }, 'UNPARSEABLE'],
    ['con una validación', BOOKING, { errors: [item('INVALID_VALUE', 'BAD_REQUEST'), item('SYSTEM_SLOW_DOWN', 'BAD_REQUEST')] }, 'UNPARSEABLE'],
    ['como aviso y con todos los anulados', ONE, { voidedTickets: [NUMBER], errors: [item('SYSTEM_SLOW_DOWN', 'WARNING')] }, 'PARTIALLY_APPLIED'],
    [
      'como aviso, con ALLOW_PARTIAL_CANCEL',
      { ...SEVERAL, errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL' },
      { voidedTickets: [NUMBER], errors: [item('SYSTEM_SLOW_DOWN', 'WARNING')] },
      'PARTIALLY_APPLIED',
    ],
  ])('SYSTEM_SLOW_DOWN %s es incierto siempre, y es el error principal de cause', async (_label, request, body, reason) => {
    const thrown = (await rejection(voidWith(router([json(200, body)]), request))) as SabreUncertainOutcomeError;
    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason });
    expect(thrown.cause).toMatchObject({ name: 'SabreBusinessError', code: 'SYSTEM_SLOW_DOWN' });
  });

  it('si el void ya se había mandado y falla el token nuevo, sigue siendo incierto (Q-156)', async () => {
    let tokens = 0;
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      if (!String(input).includes('/auth/token')) return json(401, {});
      tokens += 1;
      return tokens === 1 ? token() : json(503, {});
    });
    const thrown = await rejection(new Sabre(config({ fetch })).tickets.void(ONE));
    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'GATEWAY_5XX', requestedTickets: [NUMBER] });
  });
});

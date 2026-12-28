// Timeouts, aborts y cortes de conexión en `tickets.fulfill` y `booking.cancel` con VOID (#296,
// ADR-031, secciones 2, 4 y 6). El `fetch` mockeado respeta el `signal` como el real: rechaza con
// su motivo, y si ya estaba abortado no manda nada.
import { describe, expect, it, vi } from 'vitest';
import { Sabre, SabreBusinessError, SabreError, SabreGatewayError, SabreUncertainOutcomeError } from '../src/index.js';
import { config, json } from './helpers.js';

type Reply = (signal: AbortSignal | undefined) => Response | Promise<Response>;

const token = () => json(200, { access_token: 'T1', expires_in: 604800, token_type: 'bearer' });

/**
 * `sent` cuenta los requests del servicio que sí salieron: no los que ya venían abortados. `tokens`,
 * las peticiones de token; `onToken` recibe su número y puede devolver otra respuesta.
 */
function network(replies: Reply[], onToken: (count: number) => Response | void = () => {}) {
  const state = { sent: 0, tokens: 0 };
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    if (String(input).includes('/auth/token')) {
      return onToken(++state.tokens) ?? token();
    }
    const signal = init?.signal ?? undefined;
    signal?.throwIfAborted();
    state.sent++;
    const reply = replies.shift();
    if (reply === undefined) throw new Error(`sin respuesta para ${String(input)}`);
    return reply(signal);
  });
  return { fetch, state };
}

const onAbort = (signal: AbortSignal | undefined, act: (reason: unknown) => void) => {
  if (signal === undefined) return;
  if (signal.aborted) act(signal.reason);
  else signal.addEventListener('abort', () => act(signal.reason), { once: true });
};
/** Nunca responde: solo termina si se aborta. */
const hang: Reply = (signal) => new Promise((_, reject) => onAbort(signal, reject));
/** Responde con `status`, manda medio cuerpo y se queda colgado hasta el abort. */
const hangBodyWith =
  (status: number): Reply =>
  (signal) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"tickets":['));
          onAbort(signal, (reason) => controller.error(reason));
        },
      }),
      { status },
    );
const hangBody = hangBodyWith(200);
/** Responde, manda medio cuerpo y se corta la conexión. */
const cutBody =
  (error: unknown, status = 200): Reply =>
  () => {
    let chunks = 0;
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (chunks++ === 0) controller.enqueue(new TextEncoder().encode('{"tickets":['));
          else controller.error(error);
        },
      }),
      { status },
    );
  };

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => expect.fail('se esperaba un error'),
    (error: unknown) => error,
  );
}

interface CallOptions {
  signal?: AbortSignal;
  onRawRequest?: () => void;
}
// Sin reintentos: el token sí los tiene, y solo harían más lentos los tests en los que falla.
const fulfill = (fetch: typeof globalThis.fetch, options: CallOptions = {}) =>
  new Sabre(config({ fetch, retry: { maxRetries: 0 } })).tickets.fulfill({ confirmationId: 'ABCDEF', fulfillments: [{}] }, options);
const cancelVoid = (fetch: typeof globalThis.fetch, options: CallOptions = {}) =>
  new Sabre(config({ fetch, retry: { maxRetries: 0 } })).booking.cancel({ confirmationId: 'ABCDEF', cancelAll: true, flightTicketOperation: 'VOID' }, options);
const ticketsVoid = (fetch: typeof globalThis.fetch, options: CallOptions = {}) =>
  new Sabre(config({ fetch, retry: { maxRetries: 0 } })).tickets.void({ confirmationId: 'ABCDEF' }, options);
const cancelPlain = (fetch: typeof globalThis.fetch, options: CallOptions = {}) =>
  new Sabre(config({ fetch })).booking.cancel({ confirmationId: 'ABCDEF', cancelAll: true }, options);

/** El 401 de otra operación, con el que el consumidor aborta esta. */
const foreign401 = () => new SabreGatewayError('otra operación', { protocol: 'rest', status: 401, retryable: false });
/** El primer token sale bien; si se pide otro, falla con `status`. */
const secondTokenFails = (status: number) => (count: number) => (count === 1 ? undefined : json(status, { error: 'invalid_client' }));

/** Aborta con `reason` cuando el request ya salió. */
function abortOnceSent(reply: Reply, reason: unknown, onToken?: (count: number) => Response | void) {
  const controller = new AbortController();
  const { fetch, state } = network(
    [
      (signal) => {
        setTimeout(() => controller.abort(reason), 0);
        return reply(signal);
      },
    ],
    onToken,
  );
  return { fetch, state, signal: controller.signal };
}

describe.each([
  ['tickets.fulfill', fulfill],
  ['booking.cancel', cancelVoid],
] as const)('%s: en vuelo da incierto (#296)', (operation, call) => {
  it.each([
    ['sin respuesta', hang],
    ['a mitad del cuerpo', hangBody],
  ])('AbortSignal.timeout %s: ABORTED, con el TimeoutError en cause', async (_, reply) => {
    const { fetch, state } = network([reply]);
    const thrown = await rejection(call(fetch, { signal: AbortSignal.timeout(20) }));

    expect(thrown).toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ reason: 'ABORTED', operation, confirmationId: 'ABCDEF', retryable: false });
    expect((thrown as Error).cause).toMatchObject({ name: 'TimeoutError' });
    expect(state.sent).toBe(1);
  });

  it.each([
    ['un Error', new Error('deadline')],
    ['un string', 'deadline'],
    // P. ej. otra operación falló y el consumidor aborta las demás con ese mismo error.
    ['un SabreError', new SabreGatewayError('otra operación', { protocol: 'rest', status: 403, retryable: false })],
    ['un 401 de otra operación', new SabreGatewayError('otra operación', { protocol: 'rest', status: 401, retryable: false })],
    ['un incierto de otra operación', new SabreUncertainOutcomeError('otra', { operation: 'otra', confirmationId: 'ZZZZZZ', reason: 'TRANSPORT' })],
  ])('abort con motivo propio (%s): ABORTED, con el motivo en cause', async (_, reason) => {
    for (const reply of [hang, hangBody]) {
      const { fetch, state, signal } = abortOnceSent(reply, reason);
      const thrown = await rejection(call(fetch, { signal }));

      expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'ABORTED', operation, confirmationId: 'ABCDEF' });
      expect((thrown as Error).cause).toBe(reason);
      expect(state.sent).toBe(1);
    }
  });

  it.each([[200], [400], [503]])('la conexión se corta al leer el cuerpo de un %i: TRANSPORT, sin reintento', async (status) => {
    const cut = new TypeError('terminated');
    const { fetch, state } = network([cutBody(cut, status)]);
    const thrown = await rejection(call(fetch));

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'TRANSPORT', operation, confirmationId: 'ABCDEF' });
    expect((thrown as Error).cause).toBe(cut);
    expect(state.sent).toBe(1);
  });

  it.each([[500], [501], [502], [503], [504], [520], [522], [524], [599]])('un %i del gateway: GATEWAY_5XX, sin reintento (#298)', async (status) => {
    const { fetch, state } = network([() => json(status, { errorCode: 'ERR' })]);
    const thrown = await rejection(call(fetch));

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'GATEWAY_5XX', operation, confirmationId: 'ABCDEF' });
    expect((thrown as Error).cause).toMatchObject({ name: 'SabreGatewayError', status });
    expect(state.sent).toBe(1);
  });

  it.each([
    ['AbortError', undefined],
    ['TimeoutError', new DOMException('The operation timed out.', 'TimeoutError')],
    ['motivo propio', new Error('deadline')],
    ['un 503 de otra operación', new SabreGatewayError('otra operación', { protocol: 'rest', status: 503, retryable: true })],
  ])('un signal abortado antes de llamar (%s) sale tal cual, y no se manda nada', async (_, reason) => {
    const { fetch, state } = network([]);
    const signal = AbortSignal.abort(reason);
    const thrown = await rejection(call(fetch, { signal }));

    expect(thrown).toBe(signal.reason);
    expect(state.sent).toBe(0);
  });

  it.each([[401], [403], [502]])('abort en vuelo con el 401 de otra operación: ABORTED, sin pedir otro token (que daría %i)', async (status) => {
    for (const reply of [hang, hangBody]) {
      const reason = foreign401();
      const { fetch, state, signal } = abortOnceSent(reply, reason, secondTokenFails(status));
      const thrown = await rejection(call(fetch, { signal }));

      expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'ABORTED', operation, confirmationId: 'ABCDEF' });
      expect((thrown as Error).cause).toBe(reason);
      expect(state).toEqual({ sent: 1, tokens: 1 });
    }
  });

  it.each([[401], [403], [502]])(
    'abortado antes de mandar con el 401 de otra operación: sale tal cual, sin pedir otro token (que daría %i)',
    async (status) => {
      const reason = foreign401();
      const { fetch, state } = network([], secondTokenFails(status));

      expect(await rejection(call(fetch, { signal: AbortSignal.abort(reason) }))).toBe(reason);
      expect(state).toEqual({ sent: 0, tokens: 1 });
    },
  );

  it.each([[401], [500], [503], [520]])('si el token falla con %i y el request nunca se mandó, sale el error original (#298, Q-156)', async (status) => {
    const { fetch, state } = network([], () => json(status, { error: 'ERR' }));
    const thrown = await rejection(call(fetch));

    expect(thrown).toBeInstanceOf(SabreError);
    expect(thrown).not.toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ status });
    expect(state.sent).toBe(0);
  });

  it('si la red falla al pedir el token, sale el SabreGatewayError original (#298, Q-156)', async () => {
    const { fetch, state } = network([], () => {
      throw new TypeError('fetch failed');
    });
    const thrown = await rejection(call(fetch));

    expect(thrown).toBeInstanceOf(SabreGatewayError);
    expect(state.sent).toBe(0);
  });

  it.each([[503], [520]])('con el request ya mandado, un 401 y un %i al renovar el token siguen dando incierto (#298, Q-156)', async (status) => {
    const { fetch, state } = network([() => json(401, {})], secondTokenFails(status));
    const thrown = await rejection(call(fetch));

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'GATEWAY_5XX', operation });
    expect(state.sent).toBe(1);
  });

  it('un abort mientras se pide el token sale tal cual, y no se manda nada', async () => {
    const controller = new AbortController();
    const reason = new Error('deadline');
    const { fetch, state } = network([], () => controller.abort(reason));
    const onRawRequest = vi.fn();

    expect(await rejection(call(fetch, { signal: controller.signal, onRawRequest }))).toBe(reason);
    expect(state.sent).toBe(0);
    expect(onRawRequest).not.toHaveBeenCalled();
  });

  it.each([[400], [401], [403], [429]])('un %i sigue saliendo como SabreGatewayError, aunque el signal se aborte al llegar', async (status) => {
    for (const abort of [false, true]) {
      const controller = new AbortController();
      const reply: Reply = () => json(status, { errorCode: 'ERR' });
      const { fetch } = network([reply, reply]);
      const thrown = await rejection(call(fetch, { signal: controller.signal, onRawRequest: () => abort && controller.abort(new Error('tarde')) }));

      expect(thrown).toBeInstanceOf(SabreGatewayError);
      expect(thrown).toMatchObject({ status });
    }
  });

  it('un error de negocio sigue saliendo como SabreBusinessError', async () => {
    const { fetch } = network([() => json(200, { errors: [{ category: 'RESOURCE_NOT_FOUND', type: 'BOOKING_NOT_FOUND' }] })]);
    const thrown = await rejection(call(fetch, { signal: new AbortController().signal }));

    expect(thrown).toBeInstanceOf(SabreBusinessError);
    expect(thrown).toMatchObject({ code: 'BOOKING_NOT_FOUND' });
  });

  it('un TypeError de validación local sale tal cual, sin red', async () => {
    const { fetch } = network([]);
    const bad = { confirmationId: '' } as never;
    const sabre = new Sabre(config({ fetch }));
    const thrown = await rejection(operation === 'tickets.fulfill' ? sabre.tickets.fulfill(bad) : sabre.booking.cancel(bad));

    expect(thrown).toBeInstanceOf(TypeError);
    expect(fetch).not.toHaveBeenCalled();
  });
});

const read = (fetch: typeof globalThis.fetch, options: CallOptions = {}) => new Sabre(config({ fetch })).booking.get({ confirmationId: 'ABCDEF' }, options);

describe('abort con el 401 de otra operación en el resto de REST (#296, ADR-011)', () => {
  it.each([
    ['booking.cancel sin VOID', cancelPlain],
    ['booking.get', read],
  ] as const)('%s: sale el motivo, sin pedir otro token', async (_, call) => {
    const reason = foreign401();
    const { fetch, state, signal } = abortOnceSent(hang, reason, secondTokenFails(401));

    expect(await rejection(call(fetch, { signal }))).toBe(reason);
    expect(state).toEqual({ sent: 1, tokens: 1 });
  });

  it('un 401 de esta petición sigue pidiendo otro token', async () => {
    const { fetch, state } = network([() => json(401, {}), () => json(200, { bookingId: 'ABCDEF' })]);

    await expect(read(fetch, { signal: new AbortController().signal })).resolves.toMatchObject({ bookingId: 'ABCDEF' });
    expect(state).toEqual({ sent: 2, tokens: 2 });
  });
});

describe('lo que no cambia (#296)', () => {
  it.each([
    ['booking.cancel sin VOID', cancelPlain],
    ['booking.get', read],
  ] as const)('%s: un 520 sigue saliendo como SabreGatewayError', async (_, call) => {
    const thrown = await rejection(call(network([() => json(520, {})]).fetch));
    expect(thrown).toBeInstanceOf(SabreGatewayError);
    expect(thrown).toMatchObject({ status: 520 });
  });

  it.each([
    ['booking.cancel sin VOID', cancelPlain],
    ['booking.get', read],
  ] as const)('%s: timeout, motivo propio y cuerpo cortado salen tal cual', async (_, call) => {
    const timeout = await rejection(call(network([hang]).fetch, { signal: AbortSignal.timeout(20) }));
    expect(timeout).toMatchObject({ name: 'TimeoutError' });

    const reason = new Error('deadline');
    const { fetch, signal } = abortOnceSent(hang, reason);
    expect(await rejection(call(fetch, { signal }))).toBe(reason);

    const cut = new TypeError('terminated');
    const thrown = await rejection(call(network([cutBody(cut)]).fetch));
    expect(thrown).toBe(cut);
    expect(thrown).not.toBeInstanceOf(SabreError);
  });

  it.each([
    ['booking.cancel sin VOID', cancelPlain],
    ['booking.get', read],
  ] as const)('%s: con el signal ya abortado, onRawRequest se sigue llamando', async (_, call) => {
    const onRawRequest = vi.fn();
    await rejection(call(network([]).fetch, { signal: AbortSignal.abort(), onRawRequest }));
    expect(onRawRequest).toHaveBeenCalledTimes(1);
  });
});

/** Los 4xx del gateway fuera de la tabla de ADR-031, con y sin cuerpo. */
const OTHER_4XX = [[402], [404], [405], [408], [409], [410], [413], [422], [499]] as const;
const noBody = (status: number) => new Response(null, { status });
const htmlBody = (status: number) => new Response('<html>Request Timeout</html>', { status, headers: { 'Content-Type': 'text/html' } });

describe.each([
  ['tickets.fulfill', fulfill],
  ['tickets.void', ticketsVoid],
  ['booking.cancel', cancelVoid],
] as const)('%s: un 4xx from the gateway fuera de la tabla es incierto (#304, Q-159)', (operation, call) => {
  it.each(OTHER_4XX)('un %i: UNPARSEABLE, con el SabreGatewayError en cause y sin reintento', async (status) => {
    for (const reply of [noBody, htmlBody, (code: number) => json(code, { errorCode: 'ERR' })]) {
      const { fetch, state } = network([() => reply(status)]);
      const thrown = await rejection(call(fetch));

      expect(thrown).toBeInstanceOf(SabreUncertainOutcomeError);
      expect(thrown).toMatchObject({ reason: 'UNPARSEABLE', operation, confirmationId: 'ABCDEF', retryable: false });
      expect((thrown as Error).message).toContain(`HTTP ${status}`);
      expect((thrown as Error).cause).toMatchObject({ name: 'SabreGatewayError', protocol: 'rest', status });
      expect(state).toEqual({ sent: 1, tokens: 1 });
    }
  });

  it.each([[404], [499]])('un %i sigue siendo incierto aunque el signal se aborte al llegar', async (status) => {
    const controller = new AbortController();
    const { fetch } = network([() => noBody(status)]);
    const thrown = await rejection(call(fetch, { signal: controller.signal, onRawRequest: () => controller.abort(new Error('tarde')) }));

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'UNPARSEABLE', operation });
    expect((thrown as Error).cause).toMatchObject({ name: 'SabreGatewayError', status });
  });

  it.each([[400], [403], [429]])('un %i conserva su desenlace: SabreGatewayError con retryable: false, sin reintento', async (status) => {
    const { fetch, state } = network([() => json(status, { errorCode: 'ERR' })]);
    const thrown = await rejection(call(fetch));

    expect(thrown).toBeInstanceOf(SabreGatewayError);
    expect(thrown).not.toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ status, protocol: 'rest', code: 'ERR', retryable: false });
    expect(state.sent).toBe(1);
  });

  it('el 429 conserva el mensaje y raw, y solo cambia retryable (ADR-031, tabla de la sección 2)', async () => {
    const body = { errorCode: 'ERR.2SG.RATE', errors: [{ description: 'Too many requests' }] };
    const { fetch } = network([() => json(429, body)]);
    const thrown = (await rejection(call(fetch))) as SabreGatewayError;

    expect(thrown.retryable).toBe(false);
    expect(thrown.message).toContain('HTTP 429 ERR.2SG.RATE: Too many requests');
    expect(thrown.raw).toEqual(body);
  });

  it('un abort mientras se lee el cuerpo de un 404: ABORTED, con el motivo en cause', async () => {
    const reason = new Error('deadline');
    const { fetch, state, signal } = abortOnceSent(hangBodyWith(404), reason);
    const thrown = await rejection(call(fetch, { signal }));

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'ABORTED', operation });
    expect((thrown as Error).cause).toBe(reason);
    expect(state.sent).toBe(1);
  });

  it('un 401 conserva su desenlace: un token nuevo y, si se repite, SabreGatewayError', async () => {
    const { fetch, state } = network([() => json(401, {}), () => json(401, {})]);
    const thrown = await rejection(call(fetch));

    expect(thrown).toBeInstanceOf(SabreGatewayError);
    expect(thrown).not.toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ status: 401 });
    expect(state).toEqual({ sent: 2, tokens: 2 });
  });

  it('un 401 y después un 404: incierto, el segundo intento también pudo llegar', async () => {
    const { fetch, state } = network([() => json(401, {}), () => noBody(404)]);
    const thrown = await rejection(call(fetch));

    expect(thrown).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'UNPARSEABLE', operation });
    expect(state).toEqual({ sent: 2, tokens: 2 });
  });

  it.each([[404], [408], [409], [499]])('con el request ya mandado, un 401 y un %i al renovar el token: sale el error del token (Q-156)', async (status) => {
    const { fetch, state } = network([() => json(401, {})], secondTokenFails(status));
    const thrown = await rejection(call(fetch));

    expect(thrown).toBeInstanceOf(SabreGatewayError);
    expect(thrown).not.toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ status });
    expect(state).toEqual({ sent: 1, tokens: 2 });
  });

  it.each([[404], [408]])('si el token falla con %i y el request nunca se mandó, sale el error original', async (status) => {
    const { fetch, state } = network([], () => json(status, { error: 'ERR' }));
    const thrown = await rejection(call(fetch));

    expect(thrown).toBeInstanceOf(SabreGatewayError);
    expect(thrown).not.toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ status });
    expect(state.sent).toBe(0);
  });
});

it('tickets.void por tickets: un 409 es incierto con confirmationId vacío y requestedTickets (#304)', async () => {
  const { fetch } = network([() => noBody(409)]);
  const thrown = await rejection(new Sabre(config({ fetch, retry: { maxRetries: 0 } })).tickets.void({ tickets: ['0060000000001'] }));

  expect(thrown).toMatchObject({
    name: 'SabreUncertainOutcomeError',
    reason: 'UNPARSEABLE',
    operation: 'tickets.void',
    confirmationId: '',
    requestedTickets: ['0060000000001'],
  });
});

describe('booking.cancel sin VOID no cambia (#304)', () => {
  it.each([[404], [499]])('un %i sigue saliendo como SabreGatewayError', async (status) => {
    const { fetch, state } = network([() => noBody(status)]);
    const thrown = await rejection(cancelPlain(fetch));

    expect(thrown).toBeInstanceOf(SabreGatewayError);
    expect(thrown).not.toBeInstanceOf(SabreUncertainOutcomeError);
    expect(thrown).toMatchObject({ status });
    expect(state.sent).toBe(1);
  });

  it('un 429 sigue con retryable: true, sin reintento porque no es idempotente', async () => {
    const { fetch, state } = network([() => json(429, { errorCode: 'ERR' })]);
    const thrown = await rejection(cancelPlain(fetch));

    expect(thrown).toMatchObject({ name: 'SabreGatewayError', status: 429, retryable: true });
    expect(state.sent).toBe(1);
  });
});

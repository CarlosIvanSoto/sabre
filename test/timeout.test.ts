// Timeout por intento en REST y SOAP (#323, ADR-036). Con temporizadores falsos: ningún test espera
// de verdad. El `fetch` mockeado respeta el `signal` como el real, salvo donde se dice.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveConfig } from '../src/config.js';
import { type RestRequest, RestTransport } from '../src/http/rest-transport.js';
import { SoapTransport } from '../src/http/soap-transport.js';
import { DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS } from '../src/http/timeout.js';
import { Sabre, type SabreConfig, SabreGatewayError, SabreLegacy, type SabreSession, SabreUncertainOutcomeError } from '../src/index.js';
import getFixture from './fixtures/get-reservation.synthetic-guide.json';
import { config, json } from './helpers.js';
import { queueRS, sessionOpened, request as soapRequest, soap, success, xml } from './soap-helpers.js';

type Reply = (signal: AbortSignal | undefined) => Response | Promise<Response>;

const onAbort = (signal: AbortSignal | undefined, act: (reason: unknown) => void) => {
  if (signal?.aborted) act(signal.reason);
  else signal?.addEventListener('abort', () => act(signal.reason), { once: true });
};
/** Nunca responde: solo termina si se aborta. */
const hang: Reply = (signal) => new Promise((_, reject) => onAbort(signal, reject));
/** Ni siquiera hace caso del `signal`. */
const deaf: Reply = () => new Promise(() => {});
/** Manda los encabezados y medio cuerpo, y se queda colgado. */
const hangBody: Reply = (signal) =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"a":'));
        onAbort(signal, (reason) => controller.error(reason));
      },
    }),
  );

/** `sent` cuenta los requests del servicio; el token se contesta aparte, salvo que haya `onToken`. */
function network(replies: Reply[], onToken?: Reply) {
  const state = { sent: 0 };
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const signal = init?.signal ?? undefined;
    signal?.throwIfAborted();
    if (String(input).includes('/auth/token')) return onToken?.(signal) ?? json(200, { access_token: 'T1', expires_in: 604800, token_type: 'bearer' });
    state.sent++;
    const reply = replies.shift();
    if (reply === undefined) throw new Error('sin respuesta');
    return reply(signal);
  });
  return { fetch, state };
}

/** El resultado de `promise` y si ya terminó, sin dejar un rechazo sin manejar. */
function track(promise: Promise<unknown>) {
  const state: { settled: boolean; error?: unknown; value?: unknown } = { settled: false };
  promise.then(
    (value) => Object.assign(state, { settled: true, value }),
    (error: unknown) => Object.assign(state, { settled: true, error }),
  );
  return state;
}

/** Cuántos listeners de `abort` siguen puestos en `signal`. */
function countListeners(signal: AbortSignal) {
  const listeners = new Set<unknown>();
  const { addEventListener, removeEventListener } = signal;
  signal.addEventListener = (type: string, listener: never, options?: never) => {
    listeners.add(listener);
    addEventListener.call(signal, type, listener, options);
  };
  signal.removeEventListener = (type: string, listener: never) => {
    listeners.delete(listener);
    removeEventListener.call(signal, type, listener);
  };
  return () => listeners.size;
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

const restRequest: RestRequest = { method: 'GET', path: '/v1/x', service: 'svc', idempotent: true, auth: false };
const soapOk = () => xml(200, soap(queueRS(success)));

/** El mismo contrato en los dos transportes; sin reintentos, salvo que el test los pida. */
const transports = [
  {
    protocol: 'rest' as const,
    // Si una lectura que vence se reintenta y sale con `retryable: true`.
    retried: true,
    ok: () => json(200, { ok: true }),
    send: (overrides: Partial<SabreConfig>, options: { timeoutInMs?: number; signal?: AbortSignal; idempotent?: boolean } = {}) =>
      new RestTransport(resolveConfig(config({ retry: { maxRetries: 0 }, ...overrides })), { random: () => 0 }).request({ ...restRequest, ...options }),
  },
  {
    protocol: 'soap' as const,
    retried: false,
    ok: soapOk,
    send: (overrides: Partial<SabreConfig>, options: { timeoutInMs?: number; signal?: AbortSignal; idempotent?: boolean } = {}) =>
      new SoapTransport(resolveConfig(config({ retry: { maxRetries: 0 }, ...overrides })), { random: () => 0 }).request(
        soapRequest({ idempotent: true, ...options }),
      ),
  },
];

describe.each(transports)('timeout por intento: $protocol', ({ protocol, retried, ok, send }) => {
  it('vence a los 80 s por defecto, y no antes', async () => {
    const { fetch } = network([hang]);
    const result = track(send({ fetch }));
    await advance(DEFAULT_TIMEOUT_MS - 1);
    expect(result.settled).toBe(false);
    await advance(1);
    expect(DEFAULT_TIMEOUT_MS).toBe(80_000);
    expect(result.error).toBeInstanceOf(SabreGatewayError);
    expect(result.error).toMatchObject({ protocol, retryable: retried, status: undefined, cause: { name: 'TimeoutError' } });
    expect((result.error as Error).message).toContain('timed out after 80000 ms');
  });

  it('usa el del cliente, y el de la llamada lo pisa', async () => {
    const byClient = track(send({ fetch: network([hang]).fetch, timeoutInMs: 1_000 }));
    const byCall = track(send({ fetch: network([hang]).fetch, timeoutInMs: 1_000 }, { timeoutInMs: 3_000 }));
    await advance(1_000);
    expect(byClient.error).toBeInstanceOf(SabreGatewayError);
    expect(byCall.settled).toBe(false);
    await advance(2_000);
    expect(byCall.error).toBeInstanceOf(SabreGatewayError);
  });

  it('Infinity lo desactiva, por cliente y por llamada', async () => {
    const byClient = track(send({ fetch: network([hang]).fetch, timeoutInMs: Number.POSITIVE_INFINITY }));
    const byCall = track(send({ fetch: network([hang]).fetch }, { timeoutInMs: Number.POSITIVE_INFINITY }));
    expect(vi.getTimerCount()).toBe(0);
    await advance(24 * 3_600_000);
    expect([byClient.settled, byCall.settled]).toEqual([false, false]);
  });

  it.each([0, -1, Number.NaN, MAX_TIMEOUT_MS + 1, '5', null])('rechaza %s en la llamada con TypeError, sin llamar a la red', async (timeoutInMs) => {
    const { fetch } = network([]);
    await expect(send({ fetch }, { timeoutInMs: timeoutInMs as number })).rejects.toThrow(TypeError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('cubre la lectura del cuerpo', async () => {
    const result = track(send({ fetch: network([hangBody]).fetch, timeoutInMs: 1_000 }));
    await advance(1_000);
    expect(result.error).toMatchObject({ name: 'SabreGatewayError', cause: { name: 'TimeoutError' } });
  });

  it('vence aunque el fetch ignore el signal', async () => {
    const result = track(send({ fetch: network([deaf]).fetch, timeoutInMs: 1_000 }));
    await advance(1_000);
    expect(result.error).toMatchObject({ name: 'SabreGatewayError', cause: { name: 'TimeoutError' } });
  });

  it.each([
    ['fetch', hang],
    ['el cuerpo', hangBody],
  ])('el abort del consumidor durante %s sale con su motivo, no como timeout ni con reintento', async (_where, reply) => {
    const { fetch, state } = network([reply, ok]);
    const controller = new AbortController();
    const reason = new Error('cancelado');
    const result = track(send({ fetch, retry: { maxRetries: 3 } }, { signal: controller.signal }));
    await advance(500);
    controller.abort(reason);
    await advance(0);
    expect(result.error).toBe(reason);
    expect(state.sent).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([80_000, Number.POSITIVE_INFINITY])('el abort del consumidor corta un fetch que ignora el signal, con timeoutInMs %s', async (timeoutInMs) => {
    const { fetch, state } = network([deaf, ok]);
    const controller = new AbortController();
    const listeners = countListeners(controller.signal);
    const reason = new Error('cancelado');
    const result = track(send({ fetch, retry: { maxRetries: 3 } }, { signal: controller.signal, timeoutInMs }));
    await advance(1_000);
    expect(result.settled).toBe(false);
    controller.abort(reason);
    await advance(0);
    expect(result.error).toBe(reason);
    expect(state.sent).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(listeners()).toBe(0);
  });

  it('con un signal del consumidor sin abortar, el timeout sigue saliendo como timeout', async () => {
    const { signal } = new AbortController();
    const result = track(send({ fetch: network([hang]).fetch, timeoutInMs: 1_000 }, { signal }));
    await advance(1_000);
    expect(signal.aborted).toBe(false);
    expect(result.error).toMatchObject({ name: 'SabreGatewayError', cause: { name: 'TimeoutError' } });
  });

  it.each([
    ['responde', ok],
    ['falla la red', () => Promise.reject(new TypeError('fetch failed'))],
    ['vence', hang],
  ] as Array<[string, Reply]>)('no deja temporizador ni listener cuando %s', async (_when, reply) => {
    const { signal } = new AbortController();
    const listeners = countListeners(signal);
    const { fetch } = network([reply]);
    const result = track(send({ fetch, timeoutInMs: 1_000 }, { signal }));
    await advance(0);
    if (reply === hang) {
      expect(vi.getTimerCount()).toBe(1);
      expect(listeners()).toBe(1);
      await advance(1_000);
    }
    expect(result.settled).toBe(true);
    expect(result.error === undefined).toBe(reply === ok);
    // Al vencer, el `fetch` se aborta: sin eso la conexión colgada seguiría abierta.
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(reply === hang);
    expect(vi.getTimerCount()).toBe(0);
    expect(listeners()).toBe(0);
  });

  it.runIf(retried)('una lectura que vence se reintenta, con un plazo nuevo en cada intento', async () => {
    const { fetch, state } = network([hang, ok]);
    const result = track(send({ fetch, timeoutInMs: 1_000, retry: { maxRetries: 1 } }));
    // Vence a los 1000 ms, espera 500 y responde.
    await advance(1_500);
    expect(state.sent).toBe(2);
    expect(result).toMatchObject({ settled: true, value: expect.anything() });
    expect(result.error).toBeUndefined();
  });

  it.runIf(retried)('una lectura colgada agota 4 intentos de 80 s con los valores por defecto', async () => {
    const { fetch, state } = network([hang, hang, hang, hang]);
    const result = track(send({ fetch, retry: {} }));
    // `random: () => 0`: cada espera es el piso de 500 ms.
    await advance(4 * 80_000 + 3 * 500 - 1);
    expect(result.settled).toBe(false);
    await advance(1);
    expect(state.sent).toBe(4);
    expect(result.error).toBeInstanceOf(SabreGatewayError);
  });

  it.runIf(!retried)('una lectura que vence no se reintenta: la sesión puede seguir ocupada con ella', async () => {
    const { fetch, state } = network([hang, ok]);
    const result = track(send({ fetch, timeoutInMs: 1_000, retry: { maxRetries: 3 } }));
    await advance(60_000);
    expect(state.sent).toBe(1);
    expect(result.error).toMatchObject({ name: 'SabreGatewayError', retryable: false, cause: { name: 'TimeoutError' } });
  });

  it('un fallo de red de una lectura se sigue reintentando, y después puede vencer', async () => {
    const { fetch, state } = network([() => Promise.reject(new TypeError('fetch failed')), hang, hang]);
    const result = track(send({ fetch, timeoutInMs: 1_000, retry: { maxRetries: 2 } }));
    await advance(60_000);
    expect(state.sent).toBe(retried ? 3 : 2);
    expect(result.error).toMatchObject({ cause: { name: 'TimeoutError' } });
  });

  it('una escritura que vence no se reintenta y sale con retryable: false', async () => {
    const { fetch, state } = network([hang, ok]);
    const result = track(send({ fetch, timeoutInMs: 1_000, retry: { maxRetries: 3 } }, { idempotent: false }));
    await advance(60_000);
    expect(state.sent).toBe(1);
    expect(result.error).toMatchObject({ name: 'SabreGatewayError', retryable: false, cause: { name: 'TimeoutError' } });
  });
});

describe('timeoutInMs del cliente', () => {
  it.each([0, -1, Number.NaN, MAX_TIMEOUT_MS + 1, '5', null])('rechaza %s con TypeError', (timeoutInMs) => {
    expect(() => new Sabre(config({ timeoutInMs: timeoutInMs as number }))).toThrow(/timeoutInMs must be/);
  });

  it('acepta el máximo e Infinity', () => {
    expect(resolveConfig(config({ timeoutInMs: MAX_TIMEOUT_MS })).timeoutInMs).toBe(MAX_TIMEOUT_MS);
    expect(resolveConfig(config({ timeoutInMs: Number.POSITIVE_INFINITY })).timeoutInMs).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('timeout de una emisión, un void y un cancel', () => {
  const options = { timeoutInMs: 1_000 };
  // Con los reintentos por defecto: no deben aplicarse a ninguna de estas.
  const client = (fetch: typeof globalThis.fetch) => new Sabre(config({ fetch }));
  const uncertain: Array<[string, (sabre: Sabre, options: { timeoutInMs?: number; signal?: AbortSignal }) => Promise<unknown>]> = [
    ['tickets.fulfill', (sabre, options) => sabre.tickets.fulfill({ confirmationId: 'ABCDEF', fulfillments: [{}] }, options)],
    ['tickets.void por localizador', (sabre, options) => sabre.tickets.void({ confirmationId: 'ABCDEF' }, options)],
    ['tickets.void por boleto', (sabre, options) => sabre.tickets.void({ tickets: ['0011234567890'] }, options)],
    [
      'booking.cancel con VOID',
      (sabre, options) => sabre.booking.cancel({ confirmationId: 'ABCDEF', cancelAll: true, flightTicketOperation: 'VOID' }, options),
    ],
  ];

  describe.each([
    ['fetch colgado', hang],
    ['cuerpo colgado', hangBody],
  ])('%s', (_name, reply) => {
    it.each(uncertain)('%s: SabreUncertainOutcomeError TRANSPORT, con un solo request', async (_operation, call) => {
      const { fetch, state } = network([reply]);
      const result = track(call(client(fetch), options));
      await advance(60_000);
      expect(result.error).toBeInstanceOf(SabreUncertainOutcomeError);
      expect(result.error).toMatchObject({ reason: 'TRANSPORT', retryable: false, cause: { cause: { name: 'TimeoutError' } } });
      expect((result.error as Error).message).toContain('timed out after 1000 ms');
      expect(state.sent).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it.each(
    uncertain.flatMap(([operation, call]) => [
      [operation, 'que respeta el signal', hang, call] as const,
      [operation, 'que ignora el signal', deaf, call] as const,
    ]),
  )('%s: el abort del consumidor sale ABORTED, no TRANSPORT, con un fetch %s', async (_operation, _fetch, reply, call) => {
    const controller = new AbortController();
    const { fetch, state } = network([reply]);
    const result = track(call(client(fetch), { signal: controller.signal }));
    await advance(500);
    controller.abort();
    await advance(0);
    expect(result.error).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'ABORTED' });
    expect(state.sent).toBe(1);
  });

  it('si vence el token, la emisión nunca salió: no es incierto', async () => {
    const { fetch, state } = network([], hang);
    const result = track(
      new Sabre(config({ fetch, timeoutInMs: 1_000, retry: { maxRetries: 0 } })).tickets.fulfill({ confirmationId: 'ABCDEF', fulfillments: [{}] }),
    );
    await advance(1_000);
    expect(result.error).toBeInstanceOf(SabreGatewayError);
    expect(state.sent).toBe(0);
  });

  it('booking.cancel sin VOID: SabreGatewayError sin reintento', async () => {
    const { fetch, state } = network([hang]);
    const result = track(client(fetch).booking.cancel({ confirmationId: 'ABCDEF', cancelAll: true }, options));
    await advance(60_000);
    expect(result.error).toMatchObject({ name: 'SabreGatewayError', retryable: false });
    expect(state.sent).toBe(1);
  });
});

describe('timeout dentro de una sesión SOAP', () => {
  const reservation = (label: string) => () => {
    const found = getFixture.responses.find((response) => response.label === label);
    if (found === undefined) throw new Error(`la fixture no tiene ${label}`);
    return xml(200, found.body);
  };
  // Con los reintentos por defecto: el Update no los usa.
  const legacy = (fetch: typeof globalThis.fetch) =>
    new SabreLegacy({ environment: 'production', credentials: { username: 'V1:2468:T9PK:AA', password: 'epr-pass' }, authVersion: 'v2', fetch });
  const open = async (...replies: Reply[]) => {
    const { fetch, state } = network([sessionOpened, ...replies]);
    return { session: await legacy(fetch).openSession(), state };
  };
  const update = { locator: 'AAAAAA', receivedFrom: 'SCHEDULE CHANGE', expectedSegmentIds: ['8', '9'] };

  it('openSession que vence manda un solo SessionCreateRQ: repetirlo dejaría sesiones huérfanas', async () => {
    const { fetch, state } = network([hang, sessionOpened]);
    const result = track(legacy(fetch).openSession({ timeoutInMs: 1_000 }));
    await advance(60_000);
    expect(state.sent).toBe(1);
    expect(result.error).toMatchObject({ name: 'SabreGatewayError', retryable: false, cause: { name: 'TimeoutError' } });
  });

  // Con los reintentos por defecto: antes de la decisión 6 del PR #341, cada lectura iba 4 veces.
  it.each<[string, (session: SabreSession, options: { timeoutInMs: number }) => Promise<unknown>]>([
    ['ping', (session, options) => session.ping(options)],
    ['queue.count', (session, options) => session.queue.count({}, options)],
    ['reservation.history', (session, options) => session.reservation.history('AAAAAA', options)],
    ['command con idempotent', (session, options) => session.command('*A', { ...options, idempotent: true })],
    ['la lectura previa de confirmAirSegments', (session, options) => session.reservation.confirmAirSegments(update, options)],
  ])('%s que vence falla en el primer intento, y la sesión sigue abierta', async (_operation, call) => {
    const { session, state } = await open(hang, hang);
    const result = track(call(session, { timeoutInMs: 1_000 }));
    await advance(60_000);
    expect(state.sent).toBe(2);
    expect(result.error).toMatchObject({ name: 'SabreGatewayError', retryable: false, cause: { name: 'TimeoutError' } });
    // La siguiente llamada sí sale a la red: el SDK no da la sesión por inutilizable.
    track(call(session, { timeoutInMs: 1_000 }));
    await advance(0);
    expect(state.sent).toBe(3);
  });

  it('el ping de keepAlive que vence no se repite, y la llamada que lo espera sale a los 80 s', async () => {
    const { fetch, state } = network([sessionOpened, hang, hang]);
    const session = await legacy(fetch).openSession({ keepAlive: true });
    await advance(13 * 60_000);
    expect(state.sent).toBe(2);
    const waiting = track(session.command('*A', { timeoutInMs: 1_000 }));
    await advance(79_999);
    expect(state.sent).toBe(2);
    await advance(1);
    expect(state.sent).toBe(3);
    expect(String(fetch.mock.calls[2]?.[1]?.body)).toContain('SabreCommandLLSRQ');
    await advance(1_000);
    expect(waiting.error).toMatchObject({ name: 'SabreGatewayError', cause: { name: 'TimeoutError' } });
    // `keepAlive` quedó apagado: no hay más pings.
    await advance(30 * 60_000);
    expect(state.sent).toBe(3);
  });

  it('queue.process que vence manda QXI una vez y propaga el timeout original', async () => {
    const { fetch, state } = network([sessionOpened, hang, hang]);
    const session = await legacy(fetch).openSession();
    const result = track(session.queue.process({ queue: 100 }, async () => ({ action: 'ignore' }), { timeoutInMs: 1_000 }));
    await advance(60_000);
    expect(state.sent).toBe(3);
    expect(String(fetch.mock.calls[2]?.[1]?.body)).toContain('QXI');
    expect(result.error).toMatchObject({ name: 'SabreGatewayError', retryable: false, cause: { name: 'TimeoutError' } });
  });

  it('session.command() vence a los 80 s, y timeoutInMs de la llamada lo sube', async () => {
    const first = await open(hang);
    const byDefault = track(first.session.command('*A'));
    const second = await open(hang);
    const raised = track(second.session.command('*A', { timeoutInMs: 120_000 }));
    await advance(80_000);
    expect(byDefault.error).toMatchObject({ name: 'SabreGatewayError', retryable: false, cause: { name: 'TimeoutError' } });
    expect(raised.settled).toBe(false);
    await advance(40_000);
    expect(raised.error).toBeInstanceOf(SabreGatewayError);
    expect([first.state.sent, second.state.sent]).toEqual([2, 2]);
  });

  it.each([
    ['fetch colgado', hang],
    ['cuerpo colgado', hangBody],
  ])('confirmAirSegments, %s en el Update: incierto TRANSPORT, con un solo Update', async (_name, reply) => {
    const { session, state } = await open(reservation('official-tk'), reply);
    const result = track(session.reservation.confirmAirSegments(update, { timeoutInMs: 1_000 }));
    await advance(60_000);
    expect(result.error).toBeInstanceOf(SabreUncertainOutcomeError);
    expect(result.error).toMatchObject({ reason: 'TRANSPORT', cause: { cause: { name: 'TimeoutError' } } });
    expect((result.error as Error).message).toContain('timed out after 1000 ms');
    // SessionCreate, GetReservation y un Update: sin reintento ni IgnoreTransaction.
    expect(state.sent).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('confirmAirSegments: el abort del consumidor durante el Update sale ABORTED', async () => {
    const { session, state } = await open(reservation('official-tk'), hang);
    const controller = new AbortController();
    const result = track(session.reservation.confirmAirSegments(update, { signal: controller.signal }));
    await advance(500);
    controller.abort();
    await advance(0);
    expect(result.error).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'ABORTED' });
    expect(state.sent).toBe(3);
  });

  it('removeAirSegments: el timeout del Update también es incierto', async () => {
    const { session, state } = await open(reservation('tk-un'), hang);
    const result = track(
      session.reservation.removeAirSegments({ locator: 'AAAAAA', receivedFrom: 'SCHEDULE CHANGE', segmentIds: ['8'] }, { timeoutInMs: 1_000 }),
    );
    await advance(60_000);
    expect(result.error).toMatchObject({ name: 'SabreUncertainOutcomeError', reason: 'TRANSPORT' });
    expect(state.sent).toBe(3);
  });

  it('queue.access que vence no se reintenta y deja la cola en unknown', async () => {
    const { session, state } = await open(hang);
    const result = track(session.queue.access({ queue: 100 }, { timeoutInMs: 1_000 }));
    await advance(60_000);
    expect(result.error).toMatchObject({ name: 'SabreGatewayError', retryable: false });
    expect(state.sent).toBe(2);
    expect(session.queue.state).toBe('unknown');
  });

  // Un valor inválido solo lo rechaza el transporte: si sale este error, la opción llegó hasta él.
  it.each<[string, (session: SabreSession, options: { timeoutInMs: number }) => Promise<unknown>]>([
    ['ping', (session, options) => session.ping(options)],
    ['queue.count', (session, options) => session.queue.count({}, options)],
    ['queue.activity', (session, options) => session.queue.activity({}, options)],
    ['queue.list', (session, options) => session.queue.list({ queue: 100 }, options)],
    ['reservation.history', (session, options) => session.reservation.history('AAAAAA', options)],
    [
      'reservation.searchByUpdateDate',
      (session, options) =>
        session.reservation.searchByUpdateDate(
          { pcc: 'ABCD', from: '2026-11-16T20:19:12Z', to: '2026-11-16T20:24:13Z', timeZone: 'America/Mexico_City' },
          options,
        ),
    ],
    ['la lectura previa de reservation.confirmAirSegments', (session, options) => session.reservation.confirmAirSegments(update, options)],
    ['queue.place', (session, options) => session.queue.place({ to: [{ queue: 100, instructionCode: 11 }], locators: ['AAAAAA'] }, options)],
    ['close', (session, options) => session.close(options)],
    ['reporting.dailySalesSummary', (session, options) => session.reporting.dailySalesSummary({}, options)],
  ])('%s pasa timeoutInMs al transporte', async (_operation, call) => {
    const { session, state } = await open();
    await expect(call(session, { timeoutInMs: 0 })).rejects.toThrow(/timeoutInMs must be/);
    expect(state.sent).toBe(1);
  });
});

describe('las operaciones REST pasan timeoutInMs al transporte', () => {
  it.each<[string, (sabre: Sabre, options: { timeoutInMs: number }) => Promise<unknown>]>([
    ['air.bargainFinderMax', (sabre, options) => sabre.air.bargainFinderMax({ OTA_AirLowFareSearchRQ: {} } as never, options)],
    ['air.revalidateItinerary', (sabre, options) => sabre.air.revalidateItinerary({ OTA_AirLowFareSearchRQ: {} } as never, options)],
    [
      'air.getSeats',
      (sabre, options) =>
        sabre.air.getSeats(
          {
            segments: [
              {
                id: '1',
                bookingAirlineCode: 'AA',
                bookingFlightNumber: 1234,
                departureAirportCode: 'DFW',
                arrivalAirportCode: 'LAX',
                departureDate: '2026-12-10',
                bookingClassCode: 'Y',
              },
            ],
            passengers: [{ id: 'P1', passengerType: 'ADT' }],
          } as never,
          options,
        ),
    ],
    ['booking.get', (sabre, options) => sabre.booking.get({ confirmationId: 'ABCDEF' }, options)],
    ['booking.create', (sabre, options) => sabre.booking.create({} as never, options)],
    ['tickets.verify', (sabre, options) => sabre.tickets.verify({ confirmationId: 'ABCDEF' } as never, options)],
  ])('%s', async (_operation, call) => {
    const { fetch } = network([]);
    await expect(call(new Sabre(config({ fetch })), { timeoutInMs: 0 })).rejects.toThrow(/timeoutInMs must be/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

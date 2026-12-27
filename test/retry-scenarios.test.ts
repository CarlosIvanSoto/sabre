// Escenarios que fijan la numeración de intentos y los presupuestos de cada transporte sobre el
// ciclo común (`runWithRetries`, #325): el `attempt` y el `delayMs` de cada `sabre.request.retry`.
// Con `random: () => 0.7`, el backoff genérico da 500, 700 y 1400 ms para los exponentes 0, 1 y 2.
import { describe, expect, it, vi } from 'vitest';
import { AuthManager } from '../src/auth/auth-manager.js';
import { resolveConfig } from '../src/config.js';
import { SabreGatewayError } from '../src/errors/index.js';
import { RestTransport, type RestRequest } from '../src/http/rest-transport.js';
import { SoapTransport } from '../src/http/soap-transport.js';
import { config, json, mockFetch } from './helpers.js';
import { entry, fault, memoryLogger, queueRS, rejection, request, soap, success, xml } from './soap-helpers.js';

const random = () => 0.7;

describe('REST: el 401 reactivo no mueve la numeración del backoff genérico', () => {
  const shop: RestRequest = { method: 'POST', path: '/v5/offers/shop', service: 'bargainFinderMax', idempotent: true };
  const unauthorized = () => json(401, { errorCode: 'ERR.2SG.SEC.INVALID_CREDENTIALS' });
  const unavailable = () => json(503, {});
  const token = (n: number) => json(200, { access_token: `T${n}`, expires_in: 604800, token_type: 'bearer' });

  function setup(service: Response[]) {
    const tokens = [token(1), token(2)];
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const next = (String(input).includes('/auth/token') ? tokens : service).shift();
      if (next === undefined) throw new Error(`sin respuesta para ${String(input)}`);
      return next;
    });
    const { logger, calls } = memoryLogger();
    const sleep = vi.fn(async (_ms: number, _signal?: AbortSignal) => {});
    const resolved = resolveConfig(config({ fetch, logger }));
    const transport = new RestTransport(resolved, { random, sleep });
    transport.setAuthorizationProvider(new AuthManager(resolved, transport).bearerProvider());
    const retries = () =>
      calls.filter(([, event]) => event === 'sabre.request.retry').map(([level, , context]): Record<string, unknown> => ({ level, ...context }));
    return { transport, sleep, retries };
  }

  it('401 → 503 → ok: el reactivo y el genérico llevan el attempt 1, y el backoff usa el exponente 0', async () => {
    const { transport, sleep, retries } = setup([unauthorized(), unavailable(), json(200, { ok: true })]);

    await expect(transport.request(shop)).resolves.toEqual({ ok: true });

    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([500]);
    expect(retries()).toEqual([
      {
        level: 'warn',
        service: 'bargainFinderMax',
        method: 'POST',
        path: '/v5/offers/shop',
        attempt: 1,
        reason: 'unauthorized',
        error: expect.objectContaining({ name: 'SabreGatewayError', status: 401 }),
      },
      {
        level: 'warn',
        service: 'bargainFinderMax',
        method: 'POST',
        path: '/v5/offers/shop',
        attempt: 1,
        maxRetries: 3,
        delayMs: 500,
        error: expect.objectContaining({ name: 'SabreGatewayError', status: 503 }),
      },
    ]);
  });

  it('503 → 401 → 503 → ok: el 401 repite el attempt 2 y el segundo backoff usa el exponente 1', async () => {
    const { transport, sleep, retries } = setup([unavailable(), unauthorized(), unavailable(), json(200, { ok: true })]);

    await expect(transport.request(shop)).resolves.toEqual({ ok: true });

    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([500, 700]);
    expect(retries().map(({ attempt, reason, delayMs }) => ({ attempt, reason, delayMs }))).toEqual([
      { attempt: 1, reason: undefined, delayMs: 500 },
      { attempt: 2, reason: 'unauthorized', delayMs: undefined },
      { attempt: 2, reason: undefined, delayMs: 700 },
    ]);
  });
});

describe('SOAP: PREVIOUS ENTRY ACTIVE y USG_*_BUSY llevan presupuestos independientes', () => {
  const pea = () => xml(200, soap(queueRS(entry('Error', 'ERR.SWS.HOST.ERROR_IN_RESPONSE', 'PREVIOUS ENTRY ACTIVE'))));
  const busy = () => xml(500, soap(fault('soap-env:Server.SystemError', 'USG_IS_BUSY: request failed')));

  function setup(...responses: Response[]) {
    const fetch = mockFetch(...responses);
    const { logger, calls } = memoryLogger();
    const sleep = vi.fn(async (_ms: number, _signal?: AbortSignal) => {});
    const transport = new SoapTransport(resolveConfig(config({ environment: 'production', fetch, logger })), {
      messageId: () => 'test-uuid',
      now: () => new Date('2026-10-31T18:00:00.123Z'),
      random,
      sleep,
    });
    const retries = () =>
      calls
        .filter(([, event]) => event === 'sabre.request.retry')
        .map(([, , context]) => ({ attempt: context?.attempt, reason: context?.reason, delayMs: context?.delayMs }));
    return { fetch, transport, sleep, retries };
  }

  it('intercalados: PEA espera 1 s fijo, busy sigue su propio exponente y el 4.º busy agota el genérico', async () => {
    const { fetch, transport, sleep, retries } = setup(pea(), busy(), pea(), busy(), pea(), busy(), busy(), xml(200, soap(queueRS(success))));

    const error = (await rejection(transport.request(request({ idempotent: false })))) as SabreGatewayError;

    expect(error).toBeInstanceOf(SabreGatewayError);
    expect(error.code).toBe('USG_IS_BUSY');
    expect(fetch).toHaveBeenCalledTimes(7);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([1000, 500, 1000, 700, 1000, 1400]);
    expect(retries()).toEqual([
      { attempt: 1, reason: 'previous-entry-active', delayMs: 1000 },
      { attempt: 2, reason: 'busy', delayMs: 500 },
      { attempt: 3, reason: 'previous-entry-active', delayMs: 1000 },
      { attempt: 4, reason: 'busy', delayMs: 700 },
      { attempt: 5, reason: 'previous-entry-active', delayMs: 1000 },
      { attempt: 6, reason: 'busy', delayMs: 1400 },
    ]);
  });
});

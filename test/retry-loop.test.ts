import { describe, expect, it, vi } from 'vitest';
import { runWithRetries } from '../src/http/retry.js';
import { EventLogger, type SabreLogger } from '../src/logging/logger.js';

function logger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } satisfies SabreLogger;
}

describe('runWithRetries (ciclo común de REST y SOAP)', () => {
  it('devuelve el primer intento que no lanza, sin esperar ni loguear', async () => {
    const log = logger();
    const sleep = vi.fn(async () => {});
    const result = await runWithRetries({
      send: async (attempt) => `ok ${attempt}`,
      next: () => ({ delayMs: 1, event: {} }),
      log: new EventLogger(log),
      sleep,
    });
    expect(result).toBe('ok 0');
    expect(sleep).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('con delayMs espera, emite sabre.request.retry y avanza el número de intento', async () => {
    const log = logger();
    const sleep = vi.fn(async () => {});
    const signal = new AbortController().signal;
    const attempts: number[] = [];
    const result = await runWithRetries({
      send: async (attempt) => {
        attempts.push(attempt);
        if (attempt < 2) throw new Error(`falla ${attempt}`);
        return 'ok';
      },
      next: (_error, attempt) => ({ delayMs: 100 * (attempt + 1), event: { attempt: attempt + 1 } }),
      log: new EventLogger(log),
      sleep,
      signal,
    });
    expect(result).toBe('ok');
    expect(attempts).toEqual([0, 1, 2]);
    expect(sleep.mock.calls).toEqual([
      [100, signal],
      [200, signal],
    ]);
    expect(log.warn.mock.calls.map(([event, context]) => [event, context])).toEqual([
      ['sabre.request.retry', { attempt: 1 }],
      ['sabre.request.retry', { attempt: 2 }],
    ]);
  });

  it('con immediate repite sin esperar y con el mismo número de intento', async () => {
    const log = logger();
    const sleep = vi.fn(async () => {});
    const attempts: number[] = [];
    let first = true;
    const result = await runWithRetries({
      send: async (attempt) => {
        attempts.push(attempt);
        if (first) {
          first = false;
          throw new Error('401');
        }
        return 'ok';
      },
      next: () => ({ immediate: true, event: { reason: 'unauthorized' } }),
      log: new EventLogger(log),
      sleep,
    });
    expect(result).toBe('ok');
    expect(attempts).toEqual([0, 0]);
    expect(sleep).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledWith('sabre.request.retry', { reason: 'unauthorized' });
  });

  it('lanza el error tal cual cuando next devuelve undefined', async () => {
    const error = new Error('no reintentable');
    const next = vi.fn(() => undefined);
    await expect(
      runWithRetries({
        send: async () => {
          throw error;
        },
        next,
        log: new EventLogger(),
        sleep: async () => {},
      }),
    ).rejects.toBe(error);
    expect(next).toHaveBeenCalledWith(error, 0);
  });

  it('un error de prepare sale sin pasar por next', async () => {
    const error = new Error('token');
    const next = vi.fn(() => ({ delayMs: 1, event: {} }));
    const send = vi.fn(async () => 'ok');
    await expect(
      runWithRetries({
        prepare: async () => {
          throw error;
        },
        send,
        next,
        log: new EventLogger(),
        sleep: async () => {},
      }),
    ).rejects.toBe(error);
    expect(next).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('prepare corre antes de cada intento, también después de un paso immediate', async () => {
    const order: string[] = [];
    let failures = 2;
    await runWithRetries({
      prepare: async () => {
        order.push('prepare');
      },
      send: async (attempt) => {
        order.push(`send ${attempt}`);
        if (failures-- > 0) throw new Error('falla');
        return 'ok';
      },
      next: (_error, attempt) => (attempt === 0 && failures === 1 ? { immediate: true, event: {} } : { delayMs: 1, event: {} }),
      log: new EventLogger(),
      sleep: async () => {},
    });
    expect(order).toEqual(['prepare', 'send 0', 'prepare', 'send 0', 'prepare', 'send 1']);
  });

  it('si la espera se aborta, sale el motivo y no hay otro intento', async () => {
    const controller = new AbortController();
    const reason = new Error('abortado');
    const send = vi.fn(async () => {
      throw new Error('transitorio');
    });
    await expect(
      runWithRetries({
        send,
        next: () => ({ delayMs: 10, event: {} }),
        log: new EventLogger(),
        sleep: async () => {
          controller.abort(reason);
          throw controller.signal.reason;
        },
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

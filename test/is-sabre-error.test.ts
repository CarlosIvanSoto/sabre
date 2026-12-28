// `isSabreError` con dos copias del paquete (ADR-011, Q-083, #322).
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as sdk from '../src/index.js';
import { config } from './helpers.js';

type Sdk = typeof sdk;

/** Un error de cada clase pública, creado con las clases de `copy`. */
function errorsOf(copy: Sdk): Record<string, Error> {
  return {
    SabreError: new copy.SabreError('x', { retryable: false }),
    SabreGatewayError: new copy.SabreGatewayError('x', { protocol: 'rest', status: 500, retryable: true }),
    SabreSessionError: new copy.SabreSessionError('x', { kind: 'expired', retryable: false }),
    SabreOrchestrationError: new copy.SabreOrchestrationError('x', { code: 'SP.INTERNAL_ERROR' }),
    SabreBusinessError: new copy.SabreBusinessError('x', { service: 'createBooking', code: 'X' }),
    SabreTripSearchError: new copy.SabreTripSearchError('x', { code: 'X', reason: 'UNKNOWN' }),
    SabreReservationUpdateError: new copy.SabreReservationUpdateError('x', { code: 'X', reason: 'SABRE_ERROR' }),
    SabreUncertainOutcomeError: new copy.SabreUncertainOutcomeError('x', {
      operation: 'tickets.void',
      confirmationId: 'AAAAAA',
      reason: 'TRANSPORT',
    }),
    SabreWarning: new copy.SabreWarning('x', { service: 'createBooking', code: 'X' }),
  };
}

const classNames = Object.keys(errorsOf(sdk));

describe('isSabreError', () => {
  it('cubre todas las clases de error que exporta el SDK', () => {
    const exported = Object.entries(sdk)
      .filter(([, value]) => typeof value === 'function' && (value === sdk.SabreError || value.prototype instanceof sdk.SabreError))
      .map(([name]) => name);
    expect(exported.sort()).toEqual([...classNames].sort());
  });

  it.each(classNames)('reconoce %s de la misma copia', (name) => {
    expect(sdk.isSabreError(errorsOf(sdk)[name])).toBe(true);
  });

  it('reconoce una subclase del consumidor, aunque cambie name', () => {
    class OwnError extends sdk.SabreError {
      override name = 'OwnError';
    }
    expect(sdk.isSabreError(new OwnError('x', { retryable: false }))).toBe(true);
  });

  it('rechaza lo que no creó el SDK, aunque se llame igual', () => {
    const impostor = Object.assign(new Error('x'), { name: 'SabreError', retryable: false, raw: undefined, toJSON: () => ({}) });
    for (const value of [impostor, new Error('x'), new TypeError('x'), { name: 'SabreError' }, 'SabreError', 1, null, undefined, () => {}]) {
      expect(sdk.isSabreError(value)).toBe(false);
    }
  });

  it('la marca no sale en keys, spread, JSON ni assign', () => {
    const error = new sdk.SabreError('x', { retryable: false });
    expect(Object.getOwnPropertySymbols({ ...error })).toEqual([]);
    expect(Object.getOwnPropertySymbols(Object.assign({}, error))).toEqual([]);
    expect(JSON.parse(JSON.stringify(error))).toEqual({ name: 'SabreError', message: 'x', retryable: false });
  });

  it('estrecha el tipo desde unknown', () => {
    const error: unknown = new sdk.SabreError('x', { retryable: true });
    if (!sdk.isSabreError(error)) throw new Error('no se reconoció');
    const retryable: boolean = error.retryable;
    expect(retryable).toBe(true);
  });
});

describe('isSabreError con dos copias del paquete', () => {
  let other: Sdk;

  beforeAll(async () => {
    // Otra evaluación de los mismos módulos: clases distintas, como en una recarga en caliente.
    vi.resetModules();
    other = await import('../src/index.js');
  });

  it('las copias son distintas de verdad', () => {
    expect(other.SabreError).not.toBe(sdk.SabreError);
    expect(other.isSabreError).not.toBe(sdk.isSabreError);
  });

  it.each(classNames)('reconoce %s de la otra copia, en los dos sentidos, donde instanceof falla', (name) => {
    const theirs = errorsOf(other)[name];
    const ours = errorsOf(sdk)[name];
    expect(theirs).not.toBeInstanceOf(sdk.SabreError);
    expect(sdk.isSabreError(theirs)).toBe(true);
    expect(other.isSabreError(ours)).toBe(true);
    expect(theirs?.name).toBe(name);
  });

  it('reconoce el error que lanza un cliente de la otra copia', async () => {
    const sabre = new other.Sabre(config({ fetch: async () => new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401 }) }));
    const error: unknown = await sabre.booking.get({ confirmationId: 'AAAAAA' }).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(sdk.SabreError);
    expect(sdk.isSabreError(error)).toBe(true);
    expect((error as Error).name).toBe('SabreGatewayError');
  });
});

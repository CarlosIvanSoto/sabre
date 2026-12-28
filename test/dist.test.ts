// Verifica la salida ESM real de tsup. Requiere `npm run build` antes (la CI lo hace): si falta una entrada,
// el archivo entero falla en vez de saltarse en silencio (#324).
import { describe, expect, it } from 'vitest';
import pkg from '../package.json';

/** Importa una entrada por la ruta que publica `exports`. En variable, para que el typecheck no necesite dist/. */
async function load(entry: keyof typeof pkg.exports): Promise<unknown> {
  const path = `..${pkg.exports[entry].import.slice(1)}`;
  return import(/* @vite-ignore */ path).catch((cause: unknown) => {
    throw new Error(`no se pudo cargar ${path}: corre npm run build antes de npm test (la CI lo hace)`, { cause });
  });
}

const dist = (await load('.')) as typeof import('../src/index.js');
const testing = (await load('./testing')) as typeof import('../src/testing/index.js');
const anonymize = (await load('./anonymize')) as typeof import('../src/anonymize/index.js');

// Sin tipos de Node en el typecheck: se importa por una ruta en variable.
const fsPath = 'node:fs/promises';
const { readdir, readFile } = (await import(/* @vite-ignore */ fsPath)) as {
  readdir: (path: URL, options: { recursive: true }) => Promise<string[]>;
  readFile: (path: URL, encoding: 'utf8') => Promise<string>;
};
const distUrl = new URL('../dist/', import.meta.url);
const read = (file: string) => readFile(new URL(file, distUrl), 'utf8');

describe('build ESM (dist/)', () => {
  it('instanceof funciona sobre las clases exportadas por dist', () => {
    const { SabreError, SabreGatewayError } = dist!;
    const err = new SabreGatewayError('x', { protocol: 'rest', retryable: false });
    expect(err).toBeInstanceOf(SabreGatewayError);
    expect(err).toBeInstanceOf(SabreError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('SabreGatewayError');
  });

  it('isSabreError reconoce los errores entre dist y src, dos copias reales del paquete (#322)', async () => {
    const src = await import('../src/index.js');
    const fromDist = new dist.SabreWarning('x', { service: 'createBooking', code: 'X' });
    const fromSrc = new src.SabreWarning('x', { service: 'createBooking', code: 'X' });
    expect(fromDist).not.toBeInstanceOf(src.SabreError);
    expect(src.isSabreError(fromDist)).toBe(true);
    expect(dist.isSabreError(fromSrc)).toBe(true);
  });
});

// La subruta `sabre-client/testing` (#98): un solo archivo, fuera de la entrada principal.
describe('build ESM de sabre-client/testing (dist/)', () => {
  it('solo dist/testing.js trae el fake y las fixtures', async () => {
    const files = (await readdir(distUrl, { recursive: true })).filter((file) => file.endsWith('.js'));
    const withFake: string[] = [];
    for (const file of files) if (/createQueueFake|queueFixtures|["'][^"']*\/testing\.js["']/.test(await read(file))) withFake.push(file);
    expect(withFake).toEqual(['testing.js']);
    expect(dist).not.toHaveProperty('createQueueFake');
  });

  it('el fake de dist/testing.js funciona con el SabreLegacy de dist/index.js', async () => {
    const fake = testing.createQueueFake({ queues: { '12': [{ locator: 'AAAAAA' }] } });
    const legacy = new dist.SabreLegacy({
      environment: 'production',
      authVersion: 'v2',
      credentials: { username: 'V1:7971:ABCD:AA', password: 'x' },
      fetch: fake.fetch,
    });
    const result = await legacy.withSession((session) => session.queue.process({ queue: 12 }, () => ({ action: 'remove' })));
    expect(result).toEqual({ visited: 1, ended: 'end-of-display' });
    expect(Object.keys(testing.queueFixtures)).toContain('walk');
  });

  it('un error provocado con el fake de dist/testing.js es instancia de las clases de dist/index.js (#324)', async () => {
    const fake = testing.createQueueFake({ queues: {}, dailySales: { P8X1: { '2026-03-12': { transactions: [], errorCode: '45100' } } } });
    const legacy = new dist.SabreLegacy({
      environment: 'production',
      authVersion: 'v2',
      credentials: { username: 'V1:7971:ABCD:AA', password: 'x' },
      fetch: fake.fetch,
    });
    const error = await legacy
      .withSession((session) => session.reporting.dailySalesSummary({ pcc: 'P8X1', date: '2026-03-12' }))
      .catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(dist.SabreBusinessError);
    expect(error).toBeInstanceOf(dist.SabreError);
    // Una clase de error dentro de testing.js sería una segunda copia, y `instanceof` fallaría con ella.
    expect(await read('testing.js')).not.toMatch(/class Sabre\w*(Error|Warning)/);
  });

  it('dist/index.js exporta sabreCommandLength y MAX_COMMAND_LENGTH (#233)', () => {
    expect(dist.MAX_COMMAND_LENGTH).toBe(1023);
    expect(dist.sabreCommandLength('¥A')).toBe(3);
  });

  it('dist/index.js exporta HISTORY_ENTRY_WITHOUT_ACTION (#288)', () => {
    expect(dist.HISTORY_ENTRY_WITHOUT_ACTION).toBe('HISTORY_ENTRY_WITHOUT_ACTION');
  });

  it('dist/testing.js exporta la anonimización y queueFakePnrs, y el bundle principal no', () => {
    expect(testing.createAnonymizer().anonymize('<UniqueID ID="QWERTY"/>')).toBe('<UniqueID ID="AAAAAA"/>');
    expect(testing.isSafeHostLine('REMARKS')).toBe(true);
    expect(dist).not.toHaveProperty('createAnonymizer');
    expect(testing.queueFakePnrs(testing.queueFixtures.walk).map((pnr) => pnr.locator)).toEqual(['AAAAAA', 'AAAAAB', 'AAAAAC', 'AAAAAD']);
  });
});

// La subruta `sabre-client/anonymize` (#192): la anonimización sola, para bundles de navegador.
describe('build ESM de sabre-client/anonymize (dist/)', () => {
  it('exporta lo mismo que la anonimización de sabre-client/testing', () => {
    expect(Object.keys(anonymize).sort()).toEqual(['createAnonymizer', 'isSafeHostLine']);
    expect(anonymize.createAnonymizer().anonymize('<UniqueID ID="QWERTY"/>')).toBe('<UniqueID ID="AAAAAA"/>');
    expect(anonymize.isSafeHostLine('REMARKS')).toBe(true);
    expect(anonymize.isSafeHostLine('1.1PEREZ/JUAN')).toBe(testing.isSafeHostLine('1.1PEREZ/JUAN'));
  });

  it('no trae el fake ni las fixtures, y solo importa el módulo de la anonimización', async () => {
    const entry = await read('anonymize/index.js');
    const code = await read('testing/anonymize.js');
    expect([...entry.matchAll(/\bfrom\s*["']([^"']+)["']/g)].map((match) => match[1])).toEqual(['../testing/anonymize.js']);
    // Sin más imports, cualquier bundler mete solo estos dos archivos.
    expect(code).not.toMatch(/^\s*import\b|\bfrom\s*["']|\bimport\s*\(/m);
    expect(code).not.toContain('QueueAccessRS');
    expect(code).not.toContain('recordedAt');
    expect(code.length).toBeLessThan((await read('testing.js')).length / 10);
  });
});

// El recorrido de scripts/validate-queue-process.mjs (#262) contra el fake de `sabre-client/testing`:
// sin Sabre.
import { describe, expect, it } from 'vitest';
import { createAnonymizer, createQueueFake } from '../src/testing/index.js';
import { SabreLegacy } from '../src/index.js';
import { isCert, saveRun, testQueue, walkQueue } from '../scripts/lib/queue-process.mjs';

const signature = (locator: string) => `ABCD.ABCD*AAA 1200/01NOV26 ${locator} H`;
const pnr = (locator: string) => [' 1.1PRUEBA/UNA', signature(locator)];
const LOCATORS = ['AAAAAA', 'BBBBBB', 'CCCCCC'];

/** `failOn`: el nombre de un servicio SOAP cuyas llamadas se cortan como un fallo de red. */
async function setup(locators: readonly string[], failOn?: string) {
  const fake = createQueueFake({ queues: { '50': locators.map(pnr) } });
  const legacy = new SabreLegacy({
    environment: 'sandbox',
    authVersion: 'v2',
    credentials: { username: 'V1:7971:ABCD:AA', password: 'epr-pass' },
    fetch: async (input, init) => {
      if (failOn !== undefined && String(init?.body).includes(`>${failOn}<`)) throw new TypeError('fetch failed');
      return fake.fetch(input, init);
    },
    retry: { maxRetries: 0 },
  });
  const session = await legacy.openSession();
  const failed: string[] = [];
  const step = async (name: string, run: () => Promise<unknown>) => {
    try {
      return await run();
    } catch {
      failed.push(name);
      return undefined;
    }
  };
  const walk = (max = 10, target = session) =>
    walkQueue(target, { queue: 50, max, step: step as never, aliasOf: (locator: string) => locator });
  return { fake, session, walk, failed };
}

const commands = (fake: ReturnType<typeof createQueueFake>) => fake.calls.map((call) => call.command);

describe('validate-queue-process: recorrido', () => {
  it('recorre con limit y hasta el final sin cambiar la cola, y cierra la sesión', async () => {
    const { fake, walk, failed } = await setup(LOCATORS);
    const findings = await walk();

    expect(findings).toMatchObject({
      countBefore: 3,
      counts: [3, 3, 3],
      walks: [
        { limit: 1, visited: 1, ended: 'limit', locators: ['AAAAAA'] },
        { limit: 4, visited: 3, ended: 'end-of-display', locators: LOCATORS },
      ],
      sameFirstAfterExit: true,
      finalState: 'outside',
      closed: true,
      problems: [],
    });
    expect(failed).toEqual([]);
    expect(commands(fake)).toEqual([
      'open',
      'count',
      'access',
      'ignore',
      'exit',
      'count',
      'access',
      'ignore',
      'ignore',
      'ignore',
      'count',
      'close',
    ]);
    expect(fake.locators(50)).toEqual(LOCATORS);
    expect(fake.openSessions).toBe(0);
  });

  it('con un solo PNR hace solo el recorrido hasta el final', async () => {
    const { walk } = await setup(['AAAAAA']);
    expect(await walk()).toMatchObject({ walks: [{ limit: 2, visited: 1, ended: 'end-of-display' }], problems: [] });
  });

  it('con más PNR que el tope, el segundo recorrido para en el tope', async () => {
    const { fake, walk } = await setup(LOCATORS);
    expect(await walk(2)).toMatchObject({ walks: [{ visited: 1 }, { limit: 2, visited: 2, ended: 'limit' }], problems: [] });
    expect(fake.locators(50)).toEqual(LOCATORS);
  });

  it('con la cola vacía no entra en ella y cierra la sesión', async () => {
    const { fake, walk } = await setup([]);
    const findings = await walk();

    expect(findings.problems).toEqual(['la cola 50 está vacía: no hay nada que recorrer']);
    expect(commands(fake)).toEqual(['open', 'count', 'close']);
    expect(fake.openSessions).toBe(0);
  });

  it('si el conteo cambia, lo marca, no sigue recorriendo y cierra la sesión', async () => {
    const { fake, session, walk } = await setup(LOCATORS);
    let calls = 0;
    const count = session.queue.count.bind(session.queue);
    session.queue.count = async (...args) => {
      const response = await count(...args);
      if (++calls === 1) return response;
      return { ...response, queues: response.queues.map((entry) => ({ ...entry, count: 2 })) };
    };
    const findings = await walk();

    expect(findings.problems).toEqual(['el conteo de la cola 50 cambió: de 3 a 2']);
    expect(findings.walks).toHaveLength(1);
    expect(fake.openSessions).toBe(0);
  });

  it('si un paso lanza fuera de step, sale de la cola y cierra la sesión', async () => {
    const { fake, session } = await setup(LOCATORS);
    await expect(
      walkQueue(session, {
        queue: 50,
        max: 10,
        step: async (name: string, run: () => Promise<unknown>) => {
          if (name !== 'process con limit 1') return run() as never;
          await session.queue.access({ queue: 50 });
          throw new Error('falla a media cola');
        },
        aliasOf: (locator: string) => locator,
      }),
    ).rejects.toThrow('falla a media cola');
    expect(commands(fake)).toEqual(['open', 'count', 'access', 'exit', 'close']);
    expect(fake.openSessions).toBe(0);
  });

  const save = (findings: { problems: string[] }) => {
    const written: unknown[] = [];
    const printed: string[] = [];
    const code = saveRun(findings, {
      results: [],
      rawBodies: () => [{ operation: 'queue.count', body: '<x/>' }],
      anonymize: createAnonymizer().anonymize,
      writeFixture: (recorded: unknown) => written.push(recorded),
      print: (text: string) => printed.push(text),
    });
    return { code, written, output: printed.join('\n') };
  };

  it('con el recorrido completo escribe la fixture', async () => {
    const { walk } = await setup(LOCATORS);
    const { code, written, output } = save(await walk());

    expect(code).toBe(0);
    expect(written).toEqual([expect.objectContaining({ countBefore: 3, operations: ['queue.count'] })]);
    expect(output).toBe('');
  });

  it.each([
    ['el count inicial falla', 'QueueCountLLSRQ', 'count antes: falló'],
    ['process falla', 'QueueAccessLLSRQ', 'process con limit 1: falló'],
    ['close falla', 'SessionCloseRQ', 'la sesión SOAP no se pudo cerrar'],
  ])('si %s, no escribe la fixture y sale con código 1', async (_, service, problem) => {
    const { walk } = await setup(LOCATORS, service);
    const findings = await walk();
    const { code, written, output } = save(findings);

    expect(findings.problems).toContain(problem);
    expect(code).toBe(1);
    expect(written).toEqual([]);
    expect(output).toContain(problem);
  });

  it('con la cola vacía tampoco escribe la fixture', async () => {
    const { walk } = await setup([]);
    expect(save(await walk())).toMatchObject({ code: 1, written: [] });
  });

  it('el diagnóstico sale anonimizado, también lo que solo venía en los cuerpos', () => {
    const printed: string[] = [];
    saveRun({ problems: ['falló'] } as never, {
      results: [{ step: 'process', error: { message: 'no se pudo con QWERTY' } }],
      rawBodies: () => [{ operation: 'queue.access', body: '<UniqueID ID="QWERTY"/>' }],
      anonymize: createAnonymizer().anonymize,
      writeFixture: () => expect.unreachable(),
      print: (text: string) => printed.push(text),
    });

    expect(printed.join('\n')).toContain('no se pudo con AAAAAA');
    expect(printed.join('\n')).not.toContain('QWERTY');
  });

  it('solo corre en CERT y en una cola de prueba', () => {
    expect([undefined, 'sandbox', 'production', ''].map(isCert)).toEqual([true, true, false, false]);
    expect(['50', '511', '9', '512', 'S', ''].map(testQueue)).toEqual([50, 511, undefined, undefined, undefined, undefined]);
  });
});

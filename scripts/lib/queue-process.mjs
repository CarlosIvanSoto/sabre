// El recorrido de scripts/validate-queue-process.mjs (#262), sin credenciales ni red: la sesión
// llega de fuera, para probarlo contra el fake de `sabre-client/testing`.
//
// Solo lectura: el callback de `process` devuelve siempre `ignore`, así que de `QueueAccessRQ` solo
// salen el acceso, `I` y `QXI`. Nunca `remove` (`QR`) ni `place`.

/** Las colas de la 0 a la 49 son de sistema de Sabre: el script no entra en ellas. */
export const MIN_TEST_QUEUE = 50;
const MAX_QUEUE = 511;

/** El script corre solo en CERT: `SABRE_ENVIRONMENT` sin definir o `sandbox`. */
export const isCert = (environment) => environment === undefined || environment === 'sandbox';

/** El número de una cola de prueba (50 a 511), o `undefined` si el texto no lo es. */
export function testQueue(text) {
  if (!/^\d+$/.test(text)) return undefined;
  const queue = Number(text);
  return queue >= MIN_TEST_QUEUE && queue <= MAX_QUEUE ? queue : undefined;
}

/**
 * count → `process` con `limit: 1` (si hay 2 PNR o más: sale con `QXI`) → count → `process` hasta el
 * fin de cola → count. El segundo `process` lleva `limit: PNR + 1`, o `max` si la cola tiene más.
 * Se detiene en cuanto el conteo cambia o un recorrido no da lo esperado, y siempre sale de la cola
 * y cierra la sesión.
 *
 * `step` es el de `createRecorder`: corre un paso, anota su resultado y devuelve `undefined` si
 * falla. Devuelve los hallazgos, con los localizadores ya con alias; `problems` vacío es que todo
 * salió como se esperaba.
 */
export async function walkQueue(session, { queue, pccRequest = {}, max, step, options = {}, aliasOf }) {
  const counts = [];
  const walks = [];
  const problems = [];
  let finalState;
  let closed = false;

  const count = async (name) => {
    const value = await step(
      name,
      async () => {
        const response = await session.queue.count(pccRequest, options);
        return response.queues.find((entry) => entry.queue === queue)?.count ?? 0;
      },
      (total) => ({ queue, count: total }),
    );
    counts.push(value);
    return value;
  };

  /** `false` si el recorrido falló, no dio lo esperado o el conteo cambió. */
  const walk = async (name, limit, total) => {
    const locators = [];
    const result = await step(
      name,
      () =>
        session.queue.process(
          { queue, ...pccRequest, limit },
          (item) => {
            locators.push(aliasOf(item.locator));
            return { action: 'ignore' };
          },
          options,
        ),
      (value) => ({ limit, ...value }),
    );
    walks.push({ limit, visited: result?.visited, ended: result?.ended, locators });
    const visited = Math.min(total, limit);
    const ended = limit < total ? 'limit' : 'end-of-display';
    if (result === undefined) problems.push(`${name}: falló`);
    else if (result.visited !== visited || result.ended !== ended) {
      problems.push(`${name}: se esperaba ${visited} PNR y ${ended}, salió ${result.visited} y ${result.ended}`);
    }
    const after = await count(`count después de ${name}`);
    if (after === undefined) problems.push(`count después de ${name}: falló`);
    else if (after !== total) problems.push(`el conteo de la cola ${queue} cambió: de ${total} a ${after}`);
    return problems.length === 0;
  };

  let before;
  try {
    before = await count('count antes');
    if (before === undefined) problems.push('count antes: falló');
    else if (before === 0) problems.push(`la cola ${queue} está vacía: no hay nada que recorrer`);
    else if (before === 1 || (await walk('process con limit 1', 1, before))) {
      await walk('process hasta el final', Math.min(before + 1, max), before);
    }
  } finally {
    if (session.queue.state !== 'outside') await step('exit', () => session.queue.exit(options));
    finalState = session.queue.state;
    closed =
      (await step('close', async () => {
        await session.close(options);
        return true;
      })) === true;
  }
  if (finalState !== 'outside') problems.push(`la sesión no quedó fuera de la cola (${finalState})`);
  if (!closed) problems.push('la sesión SOAP no se pudo cerrar');

  const [first, second] = walks;
  return {
    countBefore: before,
    counts,
    walks,
    // ¿`QXI` después de `I` deja la cola en el mismo orden? Solo con los dos recorridos.
    sameFirstAfterExit: second === undefined ? undefined : first?.locators[0] === second.locators[0],
    finalState,
    closed,
    problems,
  };
}

/**
 * La fixture solo se escribe si el recorrido salió completo (`findings.problems` vacío): un intento
 * fallido no pisa la anterior. Si no, imprime los resultados anonimizados para diagnosticar.
 * `results`, `rawBodies`, `anonymize` y `writeFixture` son los de `createRecorder`. Devuelve el
 * código de salida.
 */
export function saveRun(findings, { results, rawBodies, anonymize, writeFixture, print = console.error }) {
  const raws = rawBodies();
  if (findings.problems.length === 0) {
    writeFixture({ ...findings, operations: raws.map(({ operation }) => operation) });
    return 0;
  }
  // Primero los cuerpos: de ellos salen los localizadores y nombres que puede repetir un error.
  for (const { body } of raws) anonymize(body);
  print(anonymize(JSON.stringify({ results, findings }, null, 2)));
  print(`⚠️ ${findings.problems.join('\n⚠️ ')}`);
  print('no se escribe la fixture');
  return 1;
}

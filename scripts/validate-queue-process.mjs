#!/usr/bin/env node
// `session.queue.process` contra Sabre CERT, en modo de solo lectura (#262): graba las respuestas
// reales, anonimizadas, en test/fixtures/queue.sandbox-process.json. Lo corre el usuario, con su
// confirmación en cada corrida; nunca la CI. Necesita `npm run build` antes.
//
//   SABRE_QUEUE=50 node --env-file=.env scripts/validate-queue-process.mjs
//
// Solo CERT: con SABRE_ENVIRONMENT distinto de `sandbox` no corre. La cola tiene que ser de prueba
// (50 a 511; las de 0 a 49 son de sistema de Sabre) y tener PNR: el script no coloca ninguno.
//
// Efectos: abre una sesión SOAP y la cierra aunque falle. El callback devuelve siempre `ignore`, así
// que dentro de la cola solo manda el acceso, `I` y `QXI`: nunca `QR` (remove) ni place, ningún PNR
// sale de su cola ni se mueve. Los contadores de actividad de la cola (`Ignored`) sí pueden subir.
//
// Pasos: count → `process` con `limit: 1` (si hay 2 PNR o más) → count → `process` hasta el fin de
// cola → count. Termina con código 1 si el conteo cambia, si un recorrido no da lo esperado, si la
// cola está vacía o si la sesión no se cierra.
//
// Variables: el juego único de credenciales de scripts/lib/env-credentials.mjs (SABRE_USERNAME,
// SABRE_PCC, SABRE_DOMAIN, SABRE_PASSWORD, SABRE_CLIENT_ID, SABRE_CLIENT_SECRET), SABRE_QUEUE (el
// número de la cola de prueba), SABRE_QUEUE_LIMIT (tope de PNR del segundo recorrido, 10 por
// defecto) y SABRE_QUEUE_PCC (el PCC de las colas; por defecto, el de la sesión; `target` usa
// SABRE_TARGET_PCC).
//
// La anonimización y la protección contra fugas están en scripts/lib/legacy-recorder.mjs: si queda
// un dato real, no se escribe la fixture. La consola solo muestra los alias.
import { createRecorder, legacyClient, legacyEnvironment } from './lib/legacy-recorder.mjs';
import { isCert, MIN_TEST_QUEUE, testQueue, walkQueue } from './lib/queue-process.mjs';

const fail = (message) => {
  console.error(message);
  process.exit(2);
};

if (!isCert(process.env.SABRE_ENVIRONMENT)) fail('este script solo corre en CERT: SABRE_ENVIRONMENT sin definir o sandbox');
const queue = testQueue(process.env.SABRE_QUEUE ?? '');
if (queue === undefined) fail(`SABRE_QUEUE debe ser el número de una cola de prueba (${MIN_TEST_QUEUE} a 511)`);
const max = Number(process.env.SABRE_QUEUE_LIMIT ?? 10);
if (!Number.isInteger(max) || max < 1) fail('SABRE_QUEUE_LIMIT debe ser un entero ≥ 1');

const { credentials, queuePcc, queuePccLabel, secrets } = legacyEnvironment();
const { aliasOf, step, options, logger, writeFixture, rawBodies } = createRecorder(secrets);
const legacy = legacyClient('sandbox', credentials, logger);

console.log(`entorno sandbox (CERT) · cola ${queue} · PCC de las colas: ${queuePccLabel}`);
const session = await legacy.openSession(options);
const findings = await walkQueue(session, {
  queue,
  pccRequest: queuePcc === undefined ? {} : { pcc: queuePcc },
  max,
  step,
  options,
  aliasOf,
});

// Sin PNR no hay recorrido que grabar: no se pisa una fixture anterior.
if (findings.countBefore === 0) {
  console.error(findings.problems.join('\n'));
  process.exit(1);
}

writeFixture(
  'queue.sandbox-process',
  { environment: 'sandbox', scenario: 'process', queue },
  { ...findings, operations: rawBodies().map(({ operation }) => operation) },
);
if (findings.problems.length > 0) {
  console.error(`⚠️ ${findings.problems.join('\n⚠️ ')}`);
  process.exitCode = 1;
}

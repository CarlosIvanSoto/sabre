#!/usr/bin/env node
// `session.reporting.dailySalesSummary` contra Sabre (#261, ADR-030): pide el «Summary» del día en
// curso y del anterior y graba las respuestas, anonimizadas, en
// test/fixtures/reporting.<sandbox|production>-daily-sales-validate.json. Lo corre el usuario o el
// agente con su confirmación en cada corrida; nunca la CI. Necesita `npm run build` antes.
//
//   SABRE_SALES_PCC=target node --env-file=.env scripts/validate-daily-sales.mjs
//   SABRE_ENVIRONMENT=production SABRE_SALES_PCC=target node --env-file=.env.production scripts/validate-daily-sales.mjs
//
// CERT por defecto; producción solo con SABRE_ENVIRONMENT=production. En CERT el DQB casi no tiene
// datos: lo normal es que dé 0 transacciones.
//
// Efectos: solo lectura. Abre una sesión SOAP, hace dos `DailySalesSummaryRQ` sin reintentos (sin
// `date`, y con el día anterior al `ReportDate` de la primera respuesta) y la cierra aunque fallen.
// No crea, modifica ni emite nada, y no cambia el PCC de la sesión.
//
// Si una lectura o el cierre fallan, o queda un valor real, no escribe la fixture (no pisa la
// anterior) y termina con código 1. De cada paso fallido imprime su nombre, el tipo y el código del
// error, sin el mensaje de Sabre ni los sobres; si queda un valor real, tampoco los resultados ni los
// hallazgos. Si el SDK lee menos transacciones o totales de los que trae el XML, lo avisa y escribe la
// fixture, que es la evidencia.
//
// Interrumpir con Ctrl+C (o SIGTERM) deja la sesión SOAP abierta hasta que expire: no corre el
// cierre.
//
// Variables: el juego único de credenciales de scripts/lib/env-credentials.mjs (SABRE_USERNAME,
// SABRE_PCC, SABRE_DOMAIN, SABRE_PASSWORD, SABRE_CLIENT_ID, SABRE_CLIENT_SECRET), SABRE_ENVIRONMENT
// y SABRE_SALES_PCC (el PCC del reporte; sin ella, el de la sesión; `target` usa SABRE_TARGET_PCC).
// Otro PCC necesita Branch Access.
//
// La anonimización es la de record-daily-sales.mjs (scripts/lib/daily-sales.mjs): localizadores,
// nombres, boletos, importes, firmas, PCC, agencia y el texto libre de los errores y avisos. En
// producción, además, fechas, horas y aerolíneas pasan a unas ficticias coherentes (#308). La
// consola solo muestra conteos, formatos y los tipos y códigos de error.
import { createRecorder, legacyClient } from './lib/legacy-recorder.mjs';
import { env, envCredentials } from './lib/env-credentials.mjs';
import { createDailySalesScrubber, readDailySales, salesEnvironment, saveDailySales } from './lib/daily-sales.mjs';

const fail = (message) => {
  console.error(message);
  process.exit(2);
};

const environment = salesEnvironment(process.env);
if (environment === undefined) fail(`SABRE_ENVIRONMENT debe ser sandbox o production (recibido: ${process.env.SABRE_ENVIRONMENT})`);

const { credentials, secrets } = envCredentials({ authVersion: 'v3' });
const salesPccEnv = process.env.SABRE_SALES_PCC || undefined;
const salesPcc = salesPccEnv === 'target' ? env('SABRE_TARGET_PCC') : salesPccEnv;
const salesPccLabel = salesPccEnv === 'target' ? 'SABRE_TARGET_PCC' : salesPcc === undefined ? 'el de la sesión' : 'SABRE_SALES_PCC';

const recorder = createRecorder([...secrets, salesPcc, process.env.SABRE_TARGET_PCC]);
const scrubber = createDailySalesScrubber(recorder.aliasOf);
const legacy = legacyClient(environment, credentials, recorder.logger);

console.log(`entorno ${environment} · PCC del reporte: ${salesPccLabel} · solo lectura`);
const findings = await readDailySales(() => legacy.openSession(), {
  pccRequest: salesPcc === undefined ? {} : { pcc: salesPcc },
  step: recorder.step,
  options: recorder.options,
  raws: recorder.rawBodies,
});

process.exitCode = saveDailySales(findings, {
  recorder,
  scrubber,
  fictional: environment === 'production',
  writeFixture: (recorded) =>
    recorder.writeFixture(
      `reporting.${environment}-daily-sales-validate`,
      { environment, scenario: 'daily-sales-validate', source: `scripts/validate-daily-sales.mjs (#261): PCC ${salesPccLabel}, día en curso y día anterior` },
      recorded,
    ),
});

#!/usr/bin/env node
// Fixture del «Summary» del DQB (`TKT_TravelAgencyReportsRQ` / `DailySalesSummaryRQ` 1.2.2, ADR-030,
// #223), a partir de sobres `DailySalesSummaryRS` reales ya guardados en disco. No llama a Sabre:
// recibe los XML de la prueba de solo lectura del DQB (sabre-wiki: wiki/sources/), los anonimiza por
// estructura y escribe test/fixtures/reporting.production-daily-sales-summary.json. En producción,
// la fixture sale con fechas, horas y aerolíneas ficticias (`fictionalizeSales`, #310): los
// originales no entran al repo.
// Lo corre el usuario o el agente con su confirmación; nunca la CI.
//
//   node --env-file=.env.production scripts/record-daily-sales.mjs <hoy.xml> <ayer.xml>
//
// Con `--name`, escribe otra fixture y no toca la de producción (#243). Los sobres se etiquetan
// con `--labels` (separadas por comas, una por XML) y el resto de los metadatos sale de
// `--environment`, `--recorded-at` y `--source`:
//
//   node --env-file=.env scripts/record-daily-sales.mjs --name daily-sales-void \
//     --environment sandbox --labels dia1,dia2 --recorded-at 2026-03-13 \
//     --source '…' <dia1.xml> <dia2.xml>
//
// escribe test/fixtures/reporting.sandbox-daily-sales-void.json.
//
// Variables: las credenciales (como en los demás scripts) y SABRE_TARGET_PCC, si el reporte es de
// otro PCC: todos entran como secretos.
//
// La anonimización es la de `createDailySalesScrubber` (scripts/lib/daily-sales.mjs) y, después, la
// de `createAnonymizer` (secretos y `PassengerName`, que pasa a `PASAJERO/UNO`, `PASAJERO/DOS`…). Si
// después de todo queda un valor original, corta con código 1 sin escribir.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createAnonymizer } from '../dist/testing.js';
import { createDailySalesScrubber, fictionalizeSales } from './lib/daily-sales.mjs';
import { envCredentials } from './lib/env-credentials.mjs';

const USAGE = 'uso: record-daily-sales.mjs [--name <nombre> --labels <a,b…> --environment <sandbox|production> --recorded-at <fecha> --source <texto>] <xml>…';
let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      name: { type: 'string' },
      labels: { type: 'string' },
      environment: { type: 'string' },
      'recorded-at': { type: 'string' },
      source: { type: 'string' },
    },
  });
} catch (error) {
  console.error(`${error.message}\n${USAGE}`);
  process.exit(2);
}
const { values: options, positionals: files } = args;
// Sin `--name`, todo queda como antes: la fixture de producción con el día en curso y el anterior.
const custom = options.name !== undefined;
const extra = ['labels', 'environment', 'recorded-at', 'source'].filter((key) => options[key] !== undefined);
if (!custom && extra.length > 0) {
  console.error(`--${extra.join(', --')} solo con --name: sin él se escribe la fixture de producción\n${USAGE}`);
  process.exit(2);
}
if (custom && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(options.name)) {
  console.error(`--name va en kebab-case, sin extensión (recibido: ${options.name})`);
  process.exit(2);
}
const environment = options.environment ?? 'production';
if (environment !== 'sandbox' && environment !== 'production') {
  console.error(`--environment debe ser sandbox o production (recibido: ${environment})`);
  process.exit(2);
}
if (custom && environment === 'production' && options.name === 'daily-sales-summary') {
  console.error('ese --name es la fixture de producción: corre el script sin --name');
  process.exit(2);
}
const labels = custom ? (options.labels ?? '').split(',').filter((label) => label !== '') : ['today', 'previousDay'];
if (files.length === 0 || files.length !== labels.length) {
  console.error(`${custom ? `--labels trae ${labels.length} etiquetas para ${files.length} XML` : 'faltan <hoy.xml> y <ayer.xml>'}\n${USAGE}`);
  process.exit(2);
}
if (custom && (options['recorded-at'] === undefined || options.source === undefined)) {
  console.error(`con --name hacen falta --recorded-at y --source\n${USAGE}`);
  process.exit(2);
}

const { secrets } = envCredentials({ authVersion: 'v3' });
const { anonymize, aliasOf, leaks } = createAnonymizer({ secrets: [...secrets, process.env.SABRE_TARGET_PCC] });

const scrubber = createDailySalesScrubber(aliasOf);
const responses = files.map((file, index) => ({
  operation: 'reporting.dailySalesSummary',
  label: labels[index],
  status: 200,
  body: anonymize(scrubber.scrub(readFileSync(file, 'utf8'))),
}));

const fixture = custom
  ? { recordedAt: options['recorded-at'], environment, scenario: options.name, source: options.source, responses }
  : {
      recordedAt: new Date().toISOString().slice(0, 10),
      environment: 'production',
      scenario: 'daily-sales-summary',
      source: 'sabre-wiki: prueba de solo lectura del DQB (PCC P8, día en curso y día anterior)',
      responses,
    };
let text = `${JSON.stringify(fixture, null, 2)}\n`;
if (environment === 'production') {
  // El «hoy» real es el `ReportDate` del primer sobre; `recordedAt` pasa al día siguiente del «hoy» ficticio.
  const reportDate = /ReportDate>(\d{4}-\d{2}-\d{2})</.exec(responses[0].body)?.[1];
  const today = reportDate ?? new Date().toISOString().slice(0, 10);
  const fictional = JSON.parse(fictionalizeSales(text, { today }));
  text = `${JSON.stringify({ ...fictional, recordedAt: '2026-03-13' }, null, 2)}\n`;
}

const remaining = scrubber.remaining(text);
const found = leaks(text);
if (found.length > 0 || remaining.length > 0) {
  for (const value of remaining) console.error(`  queda: ${value.replace(/[A-Z]/g, 'A').replace(/\d/g, '9')}`);
  console.error(`⚠️ la fixture todavía trae datos reales (${[...found, `${remaining.length} valores originales`].join(', ')}): no se escribe.`);
  process.exit(1);
}
const file = new URL(`../test/fixtures/reporting.${fixture.environment}-${fixture.scenario}.json`, import.meta.url);
writeFileSync(file, text);
const masked = scrubber.unknown();
if (masked.length > 0) console.log(`enmascarado por no estar en la lista: ${masked.join(', ')}`);
const { documents, passengers } = scrubber.counts();
console.log(`fixture: ${file.pathname} (${responses.length} sobres, ${documents} documentos, ${passengers} pasajeros)`);

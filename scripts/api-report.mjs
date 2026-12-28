// Corre API Extractor sobre las tres entradas del paquete (#321): `sabre-client`,
// `sabre-client/testing` y `sabre-client/anonymize`. Lee los .d.ts de dist/, o sea lo que se
// publica: compilar antes (`npm run api:check` y `npm run api:update` ya lo hacen).
//
//   node scripts/api-report.mjs           verifica: falla si la API cambió y etc/ no
//   node scripts/api-report.mjs --local   reescribe los reportes de etc/ con la API actual
//
// Los reportes de etc/ van en el commit. Un cambio en ellos es un cambio de la superficie
// pública y se revisa en el PR.
//
// Los dos modos fallan ante un error o un warning. Uno es `ae-forgotten-export`: un símbolo de una
// firma pública que no se exporta. Con `--local` el reporte se reescribe igual, pero el comando falla
// hasta que se exporte el símbolo o se saque de la firma (ver config/api-extractor/base.json).
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Extractor, ExtractorConfig } from '@microsoft/api-extractor';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const local = process.argv.includes('--local');

// Los warnings sobre el propio reporte no cuentan: con `--local` se pidió reescribirlo, y sin él lo
// cubre `apiReportChanged`.
const REPORT_STATUS = new Set(['console-api-report-copied', 'console-api-report-created', 'console-api-report-not-copied']);

let problems = false;
let outdated = false;
for (const entry of ['index', 'testing', 'anonymize']) {
  const config = ExtractorConfig.loadFileAndPrepare(join(root, 'config', 'api-extractor', `${entry}.json`));
  let warnings = 0;
  const result = Extractor.invoke(config, {
    localBuild: local,
    messageCallback: (message) => {
      if (message.logLevel === 'warning' && !REPORT_STATUS.has(message.messageId)) warnings++;
    },
  });
  if (result.errorCount > 0 || warnings > 0) {
    problems = true;
    console.error(`\nAPI Extractor encontró errores o warnings en la entrada «${entry}».`);
  }
  if (!local && result.apiReportChanged) {
    outdated = true;
    console.error(`\nEl reporte de la entrada «${entry}» no coincide con la API.`);
  }
}

if (problems) {
  console.error('\nCorrige los errores y warnings de arriba: `npm run api:update` no los resuelve.');
}
if (outdated) {
  console.error(
    '\nLa API pública cambió y el reporte de etc/ no. Si el cambio es intencional, corre ' +
      '`npm run api:update` y súbelo en el PR; si no, revierte el cambio.',
  );
}
if (problems || outdated) process.exit(1);

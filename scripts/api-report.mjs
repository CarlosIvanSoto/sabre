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
// Falla ante un error, un warning o un reporte distinto. Un símbolo olvidado (`ae-forgotten-export`)
// entra al reporte, así que también lo cambia (ver config/api-extractor/base.json).
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Extractor, ExtractorConfig } from '@microsoft/api-extractor';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const local = process.argv.includes('--local');

// Con `--local`, API Extractor avisa con un warning que reescribió o creó el reporte: es lo que se le pidió.
const REPORT_WRITTEN = new Set(['console-api-report-copied', 'console-api-report-created']);

let failed = false;
for (const entry of ['index', 'testing', 'anonymize']) {
  const config = ExtractorConfig.loadFileAndPrepare(join(root, 'config', 'api-extractor', `${entry}.json`));
  let warnings = 0;
  const result = Extractor.invoke(config, {
    localBuild: local,
    messageCallback: (message) => {
      if (message.logLevel === 'warning' && !(local && REPORT_WRITTEN.has(message.messageId))) warnings++;
    },
  });
  if (result.errorCount > 0 || warnings > 0 || (!local && result.apiReportChanged)) {
    failed = true;
    console.error(`\nAPI Extractor falló en la entrada «${entry}».`);
  }
}

if (failed) {
  console.error(
    local
      ? '\nRevisa los errores y warnings de arriba: `--local` no los corrige.'
      : '\nLa API pública cambió y el reporte de etc/ no. Si el cambio es intencional, corre ' +
          '`npm run api:update` y súbelo en el PR; si no, revierte el cambio.',
  );
  process.exit(1);
}

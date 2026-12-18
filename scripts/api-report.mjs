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
// Se usa la API de API Extractor, y no su CLI, para que `ae-forgotten-export` salga como warning
// en la consola sin hacer fallar la verificación (el CLI falla ante cualquier warning fuera de
// `--local`). Falla ante un error, un warning de otro tipo o un reporte distinto. Cuando #322
// deje en cero los símbolos olvidados, conviene dejar de ignorarlos (y volver a incluirlos en el
// reporte, ver config/api-extractor/base.json).
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Extractor, ExtractorConfig } from '@microsoft/api-extractor';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const local = process.argv.includes('--local');

let failed = false;
for (const entry of ['index', 'testing', 'anonymize']) {
  const config = ExtractorConfig.loadFileAndPrepare(join(root, 'config', 'api-extractor', `${entry}.json`));
  let otherWarnings = 0;
  const result = Extractor.invoke(config, {
    localBuild: local,
    messageCallback: (message) => {
      if (message.logLevel === 'warning' && message.messageId !== 'ae-forgotten-export') otherWarnings++;
    },
  });
  if (result.errorCount > 0 || otherWarnings > 0 || (!local && result.apiReportChanged)) {
    failed = true;
    console.error(`\nAPI Extractor falló en la entrada «${entry}».`);
  }
}

if (failed) {
  console.error(
    '\nLa API pública cambió y el reporte de etc/ no. Si el cambio es intencional, corre ' +
      '`npm run api:update` y súbelo en el PR; si no, revierte el cambio.',
  );
  process.exit(1);
}

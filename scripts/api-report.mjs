// Corre API Extractor sobre las tres entradas del paquete (#321): `sabre-client`,
// `sabre-client/testing` y `sabre-client/anonymize`. Lee los .d.ts de dist/, o sea lo que se
// publica: compilar antes (`npm run api:check` y `npm run api:update` ya lo hacen).
//
//   node scripts/api-report.mjs           verifica: falla si la API cambió y etc/ no
//   node scripts/api-report.mjs --local   reescribe los reportes de etc/ con la API actual
//
// Los reportes de etc/ van en el commit. Un cambio en ellos es un cambio de la superficie
// pública y se revisa en el PR.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const bin = join(dirname(require.resolve('@microsoft/api-extractor/package.json')), 'bin', 'api-extractor');
const local = process.argv.includes('--local');

let failed = false;
for (const entry of ['index', 'testing', 'anonymize']) {
  const args = [bin, 'run', '-c', `config/api-extractor/${entry}.json`, ...(local ? ['--local'] : [])];
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) {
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

// Falla si una utilidad del SDK vuelve a arrastrarlo entero al bundle del navegador (#324). Lee dist/,
// o sea lo que se publica: compilar antes (`npm run size:check` ya lo hace).
//
// Por cada export de LIMITS comprueba dos cosas:
//   1. Bytes: lo que pesa importarlo solo, con esbuild, minificado y para navegador.
//   2. Imports: que los módulos que usa no lleguen a ningún paquete de npm. esbuild descarta esos
//      imports si nadie los usa, pero Turbopack y webpack los conservan: el tope de bytes no los ve.
//
// Un export nuevo tiene que entrar en LIMITS o en HEAVY: si no, también falla.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Tope en bytes por export. Tiene holgura sobre lo medido: subirlo es una decisión, no un trámite. */
const LIMITS = {
  'sabre-client': {
    DEFAULT_REMOVABLE_STATUSES: 200,
    HISTORY_ENTRY_WITHOUT_ACTION: 200,
    MAX_COMMAND_LENGTH: 200,
    MESSAGE_QUEUE: 200,
    Sabre: 45_000,
    SabreBusinessError: 1_000,
    SabreError: 1_000,
    SabreGatewayError: 1_000,
    SabreOrchestrationError: 1_000,
    SabreSessionError: 1_000,
    SabreUncertainOutcomeError: 1_500,
    SabreWarning: 1_000,
    VERSION: 200,
    buildBookingFlightDetails: 5_000,
    buildCredentials: 2_000,
    buildRevalidateItineraryRequest: 5_000,
    buildSeatAvailabilityRequest: 5_000,
    isMessageQueue: 200,
    isSabreError: 200,
    parseQueueParagraph: 7_000,
    parseQueuePlaceRemark: 1_000,
    resolveHostDate: 3_000,
    sabreCommandLength: 200,
  },
  'sabre-client/anonymize': { createAnonymizer: 4_000, isSafeHostLine: 500 },
};

/** Los que necesitan el transporte SOAP, y con él fast-xml-parser. */
const HEAVY = {
  'sabre-client': ['SabreLegacy', 'SabreReservationUpdateError', 'SabreTripSearchError'],
  'sabre-client/anonymize': [],
};

/** Definido en src/index.ts, que reexporta todo el SDK: sus imports no dicen nada de él. Solo se mide en bytes. */
const IN_ENTRY = ['VERSION'];

const common = {
  absWorkingDir: root,
  bundle: true,
  format: 'esm',
  metafile: true,
  outdir: 'size-check',
  platform: 'browser',
  // Sin el tsconfig.json del repo, que apunta `sabre-client` a src/: aquí se resuelve por `exports`.
  tsconfigRaw: {},
  write: false,
};

/** Bytes del bundle que solo usa `name`, y los módulos de dist/ de los que toma código. */
async function bundleOf(entry, name) {
  const stdin = { contents: `import { ${name} } from '${entry}'; console.log(${name});`, resolveDir: root };
  const minified = await build({ ...common, stdin, minify: true });
  // Los módulos salen de otra compilación: `minify` incrusta las constantes, y su módulo no aportaría nada.
  const { metafile } = await build({ ...common, stdin });
  const [output] = Object.values(metafile.outputs);
  const modules = Object.keys(output.inputs).filter((path) => output.inputs[path].bytesInOutput > 0 && path.startsWith('dist/'));
  // Sin módulos de dist/ la medición no vale: no se resolvió lo que se publica.
  if (modules.length === 0) throw new Error(`${entry}: «${name}» no se resolvió a dist/.`);
  return { bytes: Object.values(minified.metafile.outputs)[0].bytes, modules };
}

/** Paquetes de npm a los que llegan los imports de `modules`, se usen o no. */
async function packagesFrom(modules) {
  // `ignoreAnnotations` ignora `sideEffects: false`: esbuild sigue todos los imports, como Turbopack y webpack.
  const { metafile } = await build({ ...common, entryPoints: modules, ignoreAnnotations: true, packages: 'external' });
  const imports = Object.values(metafile.inputs).flatMap((input) => input.imports);
  return [...new Set(imports.filter((item) => item.external).map((item) => item.path))];
}

const problems = [];
for (const [entry, limits] of Object.entries(LIMITS)) {
  const exported = Object.keys(await import(entry));
  const known = [...Object.keys(limits), ...HEAVY[entry]];
  for (const name of exported) if (!known.includes(name)) problems.push(`${entry}: «${name}» es nuevo y no tiene tope de peso.`);
  for (const name of known) if (!exported.includes(name)) problems.push(`${entry}: «${name}» ya no se exporta.`);

  for (const [name, limit] of Object.entries(limits)) {
    if (!exported.includes(name)) continue;
    const { bytes, modules } = await bundleOf(entry, name);
    const packages = IN_ENTRY.includes(name) ? [] : await packagesFrom(modules);
    console.log(`${name.padEnd(32)}${String(bytes).padStart(7)} B de ${limit}`);
    if (bytes > limit) problems.push(`${entry}: «${name}» pesa ${bytes} B y el tope es ${limit} B.`);
    if (packages.length > 0) problems.push(`${entry}: los imports de «${name}» llegan a ${packages.join(', ')}.`);
  }
}

if (problems.length > 0) {
  console.error(`\n${problems.map((problem) => `- ${problem}`).join('\n')}`);
  console.error('\nPon la utilidad en un módulo propio de src/, sin imports del transporte SOAP. Los topes están en scripts/check-size.mjs.');
  process.exit(1);
}
console.log('\nPeso e imports correctos.');

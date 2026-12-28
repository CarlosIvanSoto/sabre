// Falla si la versión pedida no se puede publicar o promover (#329). Lo corre
// .github/workflows/publish.yml antes de cualquier otro paso. Solo lee: el registro de npm y el
// historial de git, que tiene que estar completo (`fetch-depth: 0`).
//
//   RELEASE_ACTION=publish RELEASE_VERSION=1.2.3 RELEASE_DIST_TAG=next \
//     GITHUB_REF=refs/heads/main node scripts/check-release.mjs
//
// Sin GITHUB_SHA se comprueba HEAD.
//
// Las entradas llegan por variables de entorno, nunca interpoladas en un comando de shell.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseProblems } from './lib/release.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');
const { name, version: packageVersion } = JSON.parse(read('package.json'));

// El ref se valida por nombre y un tag puede apuntar a cualquier commit.
function isOnMain(commit) {
  const git = spawnSync('git', ['merge-base', '--is-ancestor', commit, 'origin/main'], { cwd: root, encoding: 'utf8' });
  if (git.status === 0) return true;
  if (git.status === 1) return false;
  throw new Error(`No se pudo comprobar si ${commit} está en main: ${git.error?.message ?? git.stderr.trim()}`);
}

// Sin una respuesta correcta del registro no se sabe si la versión existe: se falla.
const response = await fetch(`https://registry.npmjs.org/${name}`);
if (!response.ok) throw new Error(`El registro de npm respondió ${response.status} al consultar ${name}.`);

const problems = releaseProblems({
  action: process.env.RELEASE_ACTION ?? '',
  version: process.env.RELEASE_VERSION ?? '',
  distTag: process.env.RELEASE_DIST_TAG ?? '',
  ref: process.env.GITHUB_REF ?? '',
  onMain: isOnMain(process.env.GITHUB_SHA ?? 'HEAD'),
  packageVersion,
  changelog: read('CHANGELOG.md'),
  registry: await response.json(),
});

if (problems.length > 0) {
  console.error(problems.map((problem) => `- ${problem}`).join('\n'));
  process.exit(1);
}
console.log('Chequeos de publicación correctos.');

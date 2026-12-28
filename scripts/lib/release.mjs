// Chequeos previos a publicar o promover una versión desde GitHub Actions (#329). Puro: no lee
// archivos, ni el entorno, ni la red. Lo corre scripts/check-release.mjs.

// SemVer sin metadatos de build: npm los descarta al publicar.
// En una prerelease, un identificador numérico no lleva cero inicial (`rc.01` no vale).
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-(0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?$/;

const isPrerelease = (version) => version.includes('-');

function parse(version) {
  const dash = version.indexOf('-');
  const core = dash < 0 ? version : version.slice(0, dash);
  return { core: core.split('.').map(Number), pre: dash < 0 ? [] : version.slice(dash + 1).split('.') };
}

/** Precedencia de dos identificadores de prerelease: los numéricos van antes que los de texto. */
function compareIdentifiers(a, b) {
  const [aIsNumber, bIsNumber] = [/^\d+$/.test(a), /^\d+$/.test(b)];
  if (aIsNumber !== bIsNumber) return aIsNumber ? -1 : 1;
  if (aIsNumber) return Math.sign(Number(a) - Number(b));
  return a === b ? 0 : a < b ? -1 : 1;
}

/** Precedencia de SemVer (§11): positivo si `version` es mayor que `other`. */
function compare(version, other) {
  const [a, b] = [parse(version), parse(other)];
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return Math.sign(a.core[i] - b.core[i]);
  }
  // Una versión final va después de cualquiera de sus prereleases.
  if (a.pre.length === 0 || b.pre.length === 0) return Math.sign(b.pre.length - a.pre.length);
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const order = compareIdentifiers(a.pre[i], b.pre[i]);
    if (order !== 0) return order;
  }
  return Math.sign(a.pre.length - b.pre.length);
}

function hasChangelogSection(changelog, version) {
  const heading = `## [${version}] - `;
  return changelog.split('\n').some((line) => line.startsWith(heading) && /^\d{4}-\d{2}-\d{2}\s*$/.test(line.slice(heading.length)));
}

/**
 * Devuelve los motivos para no seguir; una lista vacía significa que se puede.
 *
 * `registry` es el documento del paquete en npm (`dist-tags` y `versions`); `onMain`, si el commit
 * de la corrida está en `main`.
 *
 * Publicar nunca hace retroceder un dist-tag. Promover sí puede: es la forma de volver atrás.
 */
export function releaseProblems({ action, version, distTag, ref, onMain, packageVersion, changelog, registry }) {
  if (action !== 'publish' && action !== 'promote') return [`Acción desconocida: «${action}».`];
  if (distTag !== 'next' && distTag !== 'latest') return [`Dist-tag no permitido: «${distTag}». Solo next o latest.`];
  if (!VERSION.test(version)) return [`«${version}» no es una versión válida. Se escribe como 1.2.3 o 1.2.3-rc.0, sin «v».`];

  const problems = [];
  const published = Object.hasOwn(registry.versions, version);
  if (ref !== 'refs/heads/main' && ref !== `refs/tags/v${version}`) {
    problems.push(`El workflow se corre desde main o desde el tag v${version}, no desde «${ref}».`);
  }
  if (!onMain) problems.push('El commit de esta corrida no está en main.');
  if (distTag === 'latest' && isPrerelease(version)) problems.push(`Una prerelease (${version}) no va a latest.`);

  if (action === 'publish') {
    const current = registry['dist-tags'][distTag];
    if (packageVersion !== version) problems.push(`package.json dice ${packageVersion} y se pidió publicar ${version}.`);
    if (!hasChangelogSection(changelog, version)) problems.push(`Falta la sección «## [${version}] - AAAA-MM-DD» en CHANGELOG.md.`);
    if (published) problems.push(`${version} ya está publicada en npm.`);
    else if (current && !(distTag === 'latest' && isPrerelease(version)) && compare(version, current) <= 0) {
      problems.push(`${version} no es mayor que ${distTag} (${current}): publicarla en ${distTag} lo haría retroceder.`);
    }
  } else if (!published) {
    problems.push(`${version} no está publicada en npm; no hay nada que promover.`);
  } else {
    if (registry.versions[version].deprecated) problems.push(`${version} está deprecada en npm.`);
    if (registry['dist-tags'][distTag] === version) problems.push(`${distTag} ya apunta a ${version}.`);
  }
  return problems;
}

// Chequeos previos a publicar o promover una versión desde GitHub Actions (#329). Puro: no lee
// archivos, ni el entorno, ni la red. Lo corre scripts/check-release.mjs.

// SemVer sin metadatos de build: npm los descarta al publicar.
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

const isPrerelease = (version) => version.includes('-');

/** Compara `major.minor.patch`; alcanza porque `latest` nunca es una prerelease. */
function isHigher(version, other) {
  const core = (v) => v.split('-')[0].split('.').map(Number);
  const [a, b] = [core(version), core(other)];
  const at = a.findIndex((part, i) => part !== b[i]);
  return at >= 0 && a[at] > b[at];
}

function hasChangelogSection(changelog, version) {
  const heading = `## [${version}] - `;
  return changelog.split('\n').some((line) => line.startsWith(heading) && /^\d{4}-\d{2}-\d{2}\s*$/.test(line.slice(heading.length)));
}

/**
 * Devuelve los motivos para no seguir; una lista vacía significa que se puede.
 *
 * `registry` es el documento del paquete en npm (`dist-tags` y `versions`).
 */
export function releaseProblems({ action, version, distTag, ref, packageVersion, changelog, registry }) {
  if (action !== 'publish' && action !== 'promote') return [`Acción desconocida: «${action}».`];
  if (distTag !== 'next' && distTag !== 'latest') return [`Dist-tag no permitido: «${distTag}». Solo next o latest.`];
  if (!VERSION.test(version)) return [`«${version}» no es una versión válida. Se escribe como 1.2.3 o 1.2.3-rc.0, sin «v».`];

  const problems = [];
  const published = Object.hasOwn(registry.versions, version);
  if (ref !== 'refs/heads/main' && ref !== `refs/tags/v${version}`) {
    problems.push(`El workflow se corre desde main o desde el tag v${version}, no desde «${ref}».`);
  }
  if (distTag === 'latest' && isPrerelease(version)) problems.push(`Una prerelease (${version}) no va a latest.`);

  if (action === 'publish') {
    const latest = registry['dist-tags'].latest;
    if (packageVersion !== version) problems.push(`package.json dice ${packageVersion} y se pidió publicar ${version}.`);
    if (!hasChangelogSection(changelog, version)) problems.push(`Falta la sección «## [${version}] - AAAA-MM-DD» en CHANGELOG.md.`);
    if (published) problems.push(`${version} ya está publicada en npm.`);
    else if (distTag === 'latest' && latest && !isPrerelease(version) && !isHigher(version, latest)) {
      problems.push(`${version} no es mayor que latest (${latest}): publicarla en latest lo haría retroceder.`);
    }
  } else if (!published) {
    problems.push(`${version} no está publicada en npm; no hay nada que promover.`);
  } else {
    if (registry.versions[version].deprecated) problems.push(`${version} está deprecada en npm.`);
    if (registry['dist-tags'][distTag] === version) problems.push(`${distTag} ya apunta a ${version}.`);
  }
  return problems;
}

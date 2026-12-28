// scripts/lib/release.mjs (#329): lo que el workflow de publicación comprueba antes de publicar o
// promover una versión.
import { describe, expect, it } from 'vitest';
import { releaseProblems } from '../scripts/lib/release.mjs';

const registry = {
  'dist-tags': { latest: '0.9.3', next: '0.10.0' },
  versions: { '0.9.2': { deprecated: 'broken build' }, '0.9.3': {}, '0.10.0': {} },
};

const publish = {
  action: 'publish',
  version: '0.11.0',
  distTag: 'next',
  ref: 'refs/heads/main',
  onMain: true,
  packageVersion: '0.11.0',
  changelog: '# Changelog\n\n## [Unreleased]\n\n## [0.11.0] - 2027-01-05\n',
  registry,
};

const promote = { ...publish, action: 'promote', version: '0.10.0', distTag: 'latest' };

describe('releaseProblems al publicar', () => {
  it('acepta una versión nueva con su sección, en next o en latest, desde main o desde su tag', () => {
    expect(releaseProblems(publish)).toEqual([]);
    expect(releaseProblems({ ...publish, distTag: 'latest', ref: 'refs/tags/v0.11.0' })).toEqual([]);
  });

  it.each([
    ['package.json con otra versión', { packageVersion: '0.10.0' }, /package\.json dice 0\.10\.0/],
    ['sin sección en el CHANGELOG', { changelog: '## [Unreleased]\n' }, /Falta la sección/],
    ['con la sección sin fecha', { changelog: '## [0.11.0] - pendiente\n' }, /Falta la sección/],
    ['desde otra rama', { ref: 'refs/heads/feat/x' }, /desde main o desde el tag/],
    ['desde el tag de otra versión', { ref: 'refs/tags/v0.10.0' }, /desde main o desde el tag/],
    ['desde un tag sobre un commit que no está en main', { ref: 'refs/tags/v0.11.0', onMain: false }, /no está en main/],
  ])('rechaza %s', (_case, change, message) => {
    expect(releaseProblems({ ...publish, ...change })).toEqual([expect.stringMatching(message)]);
  });

  it('rechaza una versión que ya está en npm', () => {
    const changelog = '## [0.10.0] - 2026-12-18\n';
    expect(releaseProblems({ ...publish, version: '0.10.0', packageVersion: '0.10.0', changelog })).toEqual([expect.stringMatching(/ya está publicada/)]);
  });

  it('rechaza latest para una prerelease', () => {
    const rc = { version: '1.0.0-rc.0', packageVersion: '1.0.0-rc.0', changelog: '## [1.0.0-rc.0] - 2027-02-01\n' };
    expect(releaseProblems({ ...publish, ...rc })).toEqual([]);
    expect(releaseProblems({ ...publish, ...rc, distTag: 'latest' })).toEqual([expect.stringMatching(/prerelease/)]);
  });

  const publishOver = (version: string, distTag: string, current: string) =>
    releaseProblems({
      ...publish,
      version,
      distTag,
      packageVersion: version,
      changelog: `## [${version}] - 2027-02-01\n`,
      registry: { 'dist-tags': { [distTag]: current }, versions: { [current]: {} } },
    });

  it.each([
    ['0.8.1', 'latest', '0.9.3'],
    ['0.9.4', 'next', '0.10.0'],
    ['1.0.0-rc.0', 'next', '1.0.0'],
    ['1.0.0-rc.2', 'next', '1.0.0-rc.10'],
    ['1.0.0-alpha', 'next', '1.0.0-beta'],
    ['1.0.0-1', 'next', '1.0.0-alpha'],
    ['1.0.0-rc', 'next', '1.0.0-rc.1'],
  ])('rechaza publicar %s en %s, que ya está en %s: retrocedería', (version, distTag, current) => {
    expect(publishOver(version, distTag, current)).toEqual([expect.stringMatching(/retroceder/)]);
  });

  it.each([
    ['0.9.4', 'latest', '0.9.3'],
    ['0.10.0', 'next', '0.9.9'],
    ['1.0.0', 'next', '1.0.0-rc.1'],
    ['1.0.0-rc.10', 'next', '1.0.0-rc.2'],
    ['1.0.0-rc.1', 'next', '1.0.0-rc'],
    ['1.0.0-alpha', 'next', '1.0.0-1'],
  ])('acepta publicar %s en %s, que está en %s', (version, distTag, current) => {
    expect(publishOver(version, distTag, current)).toEqual([]);
  });

  it.each(['', 'v0.11.0', '0.11', 'latest', '0.11.0 --tag=latest', '0.11.0"; echo x', '0.11.0+build.1', '1.0.0-rc.01', '1.0.0-01', '1.0.0-rc..1'])(
    'rechaza la versión «%s»',
    (version) => {
      expect(releaseProblems({ ...publish, version })).toEqual([expect.stringMatching(/no es una versión válida/)]);
    },
  );

  it.each(['1.0.0-0', '1.0.0-01a', '1.0.0-rc.0a1'])('admite la prerelease «%s»', (version) => {
    const changelog = `## [${version}] - 2027-02-01\n`;
    expect(releaseProblems({ ...publish, version, packageVersion: version, changelog })).toEqual([]);
  });

  it('rechaza una acción o un dist-tag fuera de la lista', () => {
    expect(releaseProblems({ ...publish, action: 'delete' })).toEqual([expect.stringMatching(/Acción desconocida/)]);
    expect(releaseProblems({ ...publish, distTag: 'beta' })).toEqual([expect.stringMatching(/Dist-tag no permitido/)]);
  });
});

describe('releaseProblems al promover', () => {
  it('acepta una versión publicada, sin mirar package.json ni el CHANGELOG', () => {
    expect(releaseProblems({ ...promote, packageVersion: '0.11.0', changelog: '' })).toEqual([]);
  });

  it('puede hacer retroceder next o latest: es la forma de volver atrás', () => {
    const back = { ...promote, version: '0.9.3', registry: { ...registry, 'dist-tags': { latest: '0.10.0', next: '0.10.0' } } };
    expect(releaseProblems({ ...back, distTag: 'next' })).toEqual([]);
    expect(releaseProblems({ ...back, distTag: 'latest' })).toEqual([]);
  });

  it.each([
    ['un commit que no está en main', { onMain: false }, /no está en main/],
    ['una versión que no está en npm', { version: '0.11.0' }, /no está publicada/],
    ['una versión deprecada', { version: '0.9.2' }, /deprecada/],
    ['el dist-tag que ya apunta a ella', { version: '0.9.3' }, /ya apunta/],
  ])('rechaza %s', (_case, change, message) => {
    expect(releaseProblems({ ...promote, ...change })).toEqual([expect.stringMatching(message)]);
  });
});

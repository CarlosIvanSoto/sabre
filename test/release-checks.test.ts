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
  ])('rechaza %s', (_case, change, message) => {
    expect(releaseProblems({ ...publish, ...change })).toEqual([expect.stringMatching(message)]);
  });

  it('rechaza una versión que ya está en npm', () => {
    const changelog = '## [0.10.0] - 2026-12-18\n';
    expect(releaseProblems({ ...publish, version: '0.10.0', packageVersion: '0.10.0', changelog })).toEqual([expect.stringMatching(/ya está publicada/)]);
  });

  it('rechaza latest para una prerelease o para una versión que lo haría retroceder', () => {
    const rc = { version: '1.0.0-rc.0', packageVersion: '1.0.0-rc.0', changelog: '## [1.0.0-rc.0] - 2027-02-01\n' };
    expect(releaseProblems({ ...publish, ...rc })).toEqual([]);
    expect(releaseProblems({ ...publish, ...rc, distTag: 'latest' })).toEqual([expect.stringMatching(/prerelease/)]);
    const old = { version: '0.8.1', packageVersion: '0.8.1', changelog: '## [0.8.1] - 2027-02-01\n', distTag: 'latest' };
    expect(releaseProblems({ ...publish, ...old })).toEqual([expect.stringMatching(/retroceder/)]);
  });

  it.each(['', 'v0.11.0', '0.11', 'latest', '0.11.0 --tag=latest', '0.11.0"; echo x', '0.11.0+build.1'])('rechaza la versión «%s»', (version) => {
    expect(releaseProblems({ ...publish, version })).toEqual([expect.stringMatching(/no es una versión válida/)]);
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

  it.each([
    ['una versión que no está en npm', { version: '0.11.0' }, /no está publicada/],
    ['una versión deprecada', { version: '0.9.2' }, /deprecada/],
    ['el dist-tag que ya apunta a ella', { version: '0.9.3' }, /ya apunta/],
  ])('rechaza %s', (_case, change, message) => {
    expect(releaseProblems({ ...promote, ...change })).toEqual([expect.stringMatching(message)]);
  });
});

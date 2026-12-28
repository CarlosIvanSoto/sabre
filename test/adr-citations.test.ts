// Las decisiones se citan por ID y cada ADR citado tiene su resumen en docs/decisions/ (#316).
import { expect, it } from 'vitest';

// Sin tipos de Node en el typecheck: se importa por una ruta en variable, como en dist.test.ts.
const fsPath = 'node:fs';
const urlPath = 'node:url';
const childPath = 'node:child_process';
const { existsSync, readFileSync } = (await import(/* @vite-ignore */ fsPath)) as {
  existsSync: (path: string) => boolean;
  readFileSync: (path: string, encoding: 'utf8') => string;
};
const { fileURLToPath } = (await import(/* @vite-ignore */ urlPath)) as { fileURLToPath: (url: URL) => string };
const { execFileSync } = (await import(/* @vite-ignore */ childPath)) as {
  execFileSync: (file: string, args: string[], options: { cwd: string; encoding: 'utf8' }) => string;
};

const root = fileURLToPath(new URL('..', import.meta.url));
// Solo lo versionado (incluido lo agregado al índice). `existsSync` salta lo borrado que sigue ahí.
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter((file) => file !== '' && existsSync(`${root}${file}`))
  .map((file) => ({ file, text: readFileSync(`${root}${file}`, 'utf8') }));

it('cada ADR que el repo cita tiene su resumen en docs/decisions/', () => {
  const cited = new Set(files.flatMap(({ text }) => text.match(/ADR-\d{3}/g) ?? []));
  expect(cited.size).toBeGreaterThan(0);
  expect([...cited].filter((id) => !existsSync(`${root}docs/decisions/${id}.md`)).sort()).toEqual([]);
});

it('ningún archivo cita las decisiones por la ruta vieja del wiki', () => {
  // Partida en dos para que este archivo no se encuentre a sí mismo.
  const oldPath = ['wiki', 'sdk'].join('/');
  expect(files.filter(({ text }) => text.includes(oldPath)).map(({ file }) => file)).toEqual([]);
});

it('ningún archivo cita una página de decisión del wiki: se cita por ID', () => {
  // Exige un nombre tras la carpeta, con o sin `.md` (wikilinks): nombrar solo la carpeta vale.
  const page = /sabre-client\/decisiones\/[\w-]+/;
  expect(files.filter(({ text }) => page.test(text)).map(({ file }) => file)).toEqual([]);
});

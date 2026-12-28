// Los tests, ejemplos y docs usan PCC de ejemplo: los de EXAMPLE_PCCS (test/soap-helpers.ts).
import { expect, it } from 'vitest';
import { EXAMPLE_PCCS } from './soap-helpers.js';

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

// Dónde aparece un PCC con forma reconocible: un campo con nombre, un username EPR y la pantalla de `AAA`.
const PATTERNS = [
  /(?:[Pp]seudoCityCode|\bpcc|\b(?:target|ticketing)Pcc|SABRE_(?:TARGET_|SESSION_)?PCC|<Organization|<eb:CPAId)(?:\\?["'])?\s*[:=>]\s*\\?["']?([A-Z0-9]{3,4})(?![A-Za-z0-9_])/g,
  /\bV1:[\w.-]+:([A-Z0-9]{3,4}):[A-Z]{2,3}\b/g,
  /\b([A-Z0-9]{3,4})\.([A-Z0-9]{3,4})\*[A-Z0-9]{2,4}\b/g,
];

const root = fileURLToPath(new URL('..', import.meta.url));

it('los campos de PCC usan valores de ejemplo', () => {
  const found = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter((file) => file !== '' && file !== 'package-lock.json' && existsSync(`${root}${file}`))
    .flatMap((file) => {
      const text = readFileSync(`${root}${file}`, 'utf8');
      return PATTERNS.flatMap((pattern) => [...text.matchAll(pattern)])
        .flatMap((match) => match.slice(1))
        .map((pcc) => ({ file, pcc }));
    });
  expect(found.length).toBeGreaterThan(0);
  expect(found.filter(({ pcc }) => !EXAMPLE_PCCS.includes(pcc!))).toEqual([]);
});

// Lo que ve el consumidor va en inglés (#335): el JSDoc de los .d.ts y los textos de src/ (mensajes de error,
// avisos y logger). Los comentarios internos siguen en español y no se revisan. Requiere `npm run build` antes,
// como dist.test.ts. Detecta español, no malas traducciones: no sustituye la revisión.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// Sin tipos de Node en el typecheck: se importa por una ruta en variable.
const fsPath = 'node:fs/promises';
const { readdir, readFile } = (await import(/* @vite-ignore */ fsPath)) as {
  readdir: (path: URL, options: { recursive: true }) => Promise<string[]>;
  readFile: (path: URL, encoding: 'utf8') => Promise<string>;
};
const root = new URL('../', import.meta.url);

/** Signos que el inglés no usa, y la abreviatura `Ej.`. */
const SPANISH_MARKS = /[áéíóúüñ¿¡«»]|\bEj\.|\bp\. ej\./i;

/**
 * Palabras que delatan una frase en español sin tildes. Entre todas marcan cada texto que tradujo #335. Las que
 * también existen en inglés (`actual`, `van`, `no`, `a`, `son`, `sea`, `fatal`, `total`) no pueden estar.
 */
const SPANISH_WORDS = new Set(
  `ante antes aunque cada como con contra cuando cual cuyo de del desde donde durante el ella ellos en entre es esa ese
  eso esta estas este esto estos fue fueron ha han hasta hay la las le les lo los mientras muy ni nunca o otra otro
  para pero por porque pues puede pueden que quien se ser si siempre sin sino sobre solo su sus tal tener tiene tras un
  una uno unos usa ver y ya
  admite ausente boleto boletos clave cola colas correo devuelve emisiones emitir entrada espera falta fallo
  fecha fechas forzado impuesto impuestos libre llamada localizador minutos monto necesita nombre nombres operado
  pasajero pasajeros recibe reconocido reserva reservas respuesta resto salida secreto segmento segmentos segundos
  tarifa tarjeta usuario valor valores vuelo vuelos`
    .split(/\s+/)
    .filter((word) => /^[a-z]+$/.test(word)),
);

/** Textos que se aceptan aunque los marque la detección, tal cual aparecen. Vacía: se agrega uno solo con su razón. */
const ALLOWED: ReadonlySet<string> = new Set<string>([]);

/** El primer rastro de español en el texto, o `undefined`. Un código en mayúsculas (`LA`, `Y`) no es una palabra. */
function spanishIn(text: string): string | undefined {
  if (ALLOWED.has(text)) return undefined;
  const mark = SPANISH_MARKS.exec(text)?.[0];
  if (mark !== undefined) return mark;
  const words = text.match(/(?<![\w@./-])[A-Za-z]?[a-z]*(?![\w@/-])/g) ?? [];
  return words.find((word) => SPANISH_WORDS.has(word.length === 1 ? word : word.toLowerCase()));
}

interface Snippet {
  line: number;
  text: string;
}

const lineOf = (source: string, position: number) => source.slice(0, position).split('\n').length;

/** Los JSDoc de un `.d.ts`, cada uno en una sola línea. */
function jsdoc(source: string): Snippet[] {
  return [...source.matchAll(/\/\*\*[\s\S]*?\*\//g)].map((match) => ({
    line: lineOf(source, match.index),
    text: match[0]
      .slice(3, -2)
      .replace(/^\s*\* ?/gm, '')
      .replace(/\s+/g, ' ')
      .trim(),
  }));
}

/** Los textos de un módulo, sin comentarios ni rutas de `import`. En una plantilla, `{…}` ocupa el lugar de cada expresión. */
function literals(file: string, source: string): Snippet[] {
  const found: Snippet[] = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    const line = () => lineOf(source, node.getStart(tree));
    if (ts.isStringLiteralLike(node)) found.push({ line: line(), text: node.text });
    if (ts.isTemplateExpression(node)) {
      found.push({ line: line(), text: [node.head, ...node.templateSpans.map((span) => span.literal)].map((part) => part.text).join('{…}') });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** Un renglón por hallazgo, con archivo, línea, lo que lo delata y el texto: es lo que muestra el test al fallar. */
async function spanishTexts(dir: 'dist/' | 'src/', extension: string, extract: (file: string, source: string) => Snippet[]) {
  const base = new URL(dir, root);
  const names = await readdir(base, { recursive: true }).catch((cause: unknown) => {
    throw new Error(`no se pudo leer ${dir}: corre npm run build antes de npm test (la CI lo hace)`, { cause });
  });
  const findings: string[] = [];
  let checked = 0;
  for (const name of names.filter((file) => file.endsWith(extension)).sort()) {
    for (const { line, text } of extract(name, await readFile(new URL(name, base), 'utf8'))) {
      checked++;
      const trace = spanishIn(text);
      if (trace !== undefined) findings.push(`${dir}${name}:${line} («${trace}»): ${text}`);
    }
  }
  return { checked, findings };
}

describe('idioma de la superficie pública (#335)', () => {
  it('el JSDoc de dist/*.d.ts está en inglés', async () => {
    const { checked, findings } = await spanishTexts('dist/', '.d.ts', (_file, source) => jsdoc(source));
    expect(checked).toBeGreaterThan(500);
    expect(findings, 'JSDoc público en español: tradúcelo en src/ y vuelve a correr npm run build').toEqual([]);
  });

  it('los textos de src/ están en inglés', async () => {
    const { checked, findings } = await spanishTexts('src/', '.ts', literals);
    expect(checked).toBeGreaterThan(500);
    expect(findings, 'texto en español en src/: los mensajes del SDK van en inglés').toEqual([]);
  });

  it.each([
    ['Impuesto individual', 'Impuesto'],
    ['`Cash` o `Credit`.', 'o'],
    ['Ej.: `AA`', 'Ej.'],
    ['la sesión expiró', 'ó'],
    ['sin respuesta de Sabre', 'sin'],
  ])('detecta «%s»', (text, trace) => {
    expect(spanishIn(text)).toBe(trace);
  });

  it.each(['Passenger Van', 'the actual total is not fatal', 'LA', 'Y', 'PASAJERO/UNO', 'e.g. `AA`'])('no marca «%s»', (text) => {
    expect(spanishIn(text)).toBeUndefined();
  });
});

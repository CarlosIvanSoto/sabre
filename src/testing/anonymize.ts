// Anonimización de las respuestas de colas grabadas (la regla de #96, ADR-018), la misma que usan
// los scripts que graban fixtures. Exportada para que los consumidores no la repitan (ADR-027, D1).
// Solo Web Standard APIs: corre en cualquier runtime.

/** Which real data was left in a text: what `Anonymizer.leaks` returns. */
export type AnonymizerLeak = 'secreto' | 'localizador' | 'nombre' | 'línea del PNR' | 'token';

export interface AnonymizerOptions {
  /**
   * Values that must never be left: credentials, user, PCC. Each one becomes `XXXX` wherever it
   * appears. Those that are not strings or have fewer than 3 characters are ignored.
   */
  secrets?: ReadonlyArray<string | undefined>;
}

/**
 * An anonymization with memory: the same locator always gets the same alias and the same passenger
 * the same fake name, in every text that goes through it. One per recording.
 */
export interface Anonymizer {
  /**
   * A SOAP envelope or any text with its XML (also a JSON with XML inside):
   * - each `UniqueID@ID` becomes an alias (`AAAAAA`, `AAAAAB`…), and the real locator is replaced
   *   with its alias in the whole text;
   * - `PassengerName` becomes `PASAJERO/UNO`, `PASAJERO/DOS`…, and `Group` becomes `GRUPO`;
   * - `AgentSine` becomes `AAA` (except `SABRE`), `PseudoCityCode` becomes `XXXX` and `LNIATA`
   *   becomes `XXXXXX`;
   * - each `<Text>` goes through `maskLine`;
   * - the `secrets` become `XXXX`.
   */
  anonymize(text: string): string;
  /**
   * A PNR line in host format. Those in the allowlist (`isSafeHostLine`) stay as is; in the rest,
   * letters become `X` and digits become `9`. The `QUEUE LIST FOR <PCC>` header only masks the PCC,
   * and `RECEIVED FROM - ` keeps the prefix. The signature line (`… HHMM/DDMMMYY <locator> H`)
   * keeps its shape, and the locator only if it is already an alias: that is where the locator of
   * the next PNR comes from in `place` inside a queue. Call it after giving the locators an alias.
   */
  maskLine(line: string): string;
  /** `maskLine` on each line of a paragraph, e.g. `QueueItem.paragraph`. */
  maskParagraph(lines: readonly string[]): string[];
  /** The alias of a locator: it is assigned the first time, in order (`AAAAAA`, `AAAAAB`…). */
  aliasOf(locator: string): string;
  /**
   * Which real data is still in `text`, without duplicates: a `secret`, a locator or a name that
   * already has an alias, a PNR line that was masked, or a session token. Empty if there is none
   * left. Use it to avoid writing a fixture that still has real data.
   */
  leaks(text: string): AnonymizerLeak[];
}

const NAMES = ['UNO', 'DOS', 'TRES', 'CUATRO', 'CINCO', 'SEIS', 'SIETE', 'OCHO', 'NUEVE', 'DIEZ'];

/** Líneas de un PNR en formato de host que quedan tal cual: no traen datos del pasajero. */
const SAFE_LINES: readonly RegExp[] = [
  /^\s*$/,
  // Aviso PIC: 011  SEE REMARKS. Sin dígitos después del número: una línea de `list`
  // (`100  ABC123  PLT  MAM  01JUN26  1948`) también empieza con 3 dígitos y trae el sine.
  /^\s*\d{3}\s{2,}[A-Z][A-Z ,./-]*$/,
  /^\s*END OF DISPLAY FOR REQUESTED DATA\s*$/,
  /^\s*(TKT\/TIME LIMIT|PHONES|REMARKS|ADDRESS|INVOICED|GENERAL FACTS|[A-Z0-9]{2} FACTS|NO ITIN)\s*$/,
  /^\s*PASSENGER EMAIL DATA EXISTS\s+\*PE TO DISPLAY ALL\s*$/,
];

/**
 * Whether a PNR line in host format stays as is when anonymizing: it is in the allowlist of #96
 * (empty lines, PIC messages such as `011  SEE REMARKS`, section titles such as `REMARKS`, the end
 * of the queue).
 */
export function isSafeHostLine(line: string): boolean {
  return SAFE_LINES.some((pattern) => pattern.test(line));
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (text: string) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) => ENTITIES[entity] ?? '');
const encode = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const masked = (text: string) => text.replace(/\p{L}/gu, 'X').replace(/\p{N}/gu, '9');

/** See `Anonymizer`. */
export function createAnonymizer(options: AnonymizerOptions = {}): Anonymizer {
  const secrets = (options.secrets ?? [])
    .filter((value): value is string => typeof value === 'string' && value.length >= 3)
    .sort((a, b) => b.length - a.length);
  const redactSecrets = (text: string) => secrets.reduce((value, secret) => value.split(secret).join('XXXX'), text);
  const locatorAliases = new Map<string, string>();
  const realNames = new Map<string, string>();
  const maskedLines = new Set<string>();

  const aliasOf = (locator: string): string => {
    let alias = locatorAliases.get(locator);
    if (alias === undefined) {
      const n = locatorAliases.size;
      // Base 26 en cuatro letras: `AAAAAA`, `AAAAAB`… y sigue en letras después del 676 (`AAABAA`).
      const letters = [17576, 676, 26, 1].map((size) => String.fromCharCode(65 + (Math.floor(n / size) % 26))).join('');
      alias = `AA${letters}`;
      locatorAliases.set(locator, alias);
    }
    return alias;
  };
  const fakeName = (name: string): string => {
    let fake = realNames.get(name);
    if (fake === undefined) {
      fake = `PASAJERO/${NAMES[realNames.size] ?? realNames.size + 1}`;
      realNames.set(name, fake);
    }
    return fake;
  };

  function anonymizeLine(line: string): string {
    if (isSafeHostLine(line)) return line;
    const header = /^(\s*QUEUE LIST FOR )\S+(\s+QUEUE )(\S+)\s*$/.exec(line);
    if (header !== null) return `${header[1]}XXXX${header[2]}${header[3]}`;
    const received = /^(\s*RECEIVED FROM - )(.*)$/.exec(line);
    const signature = /^(.*\s)(\d{4}\/\d{2}[A-Z]{3}\d{2})(\s+)([A-Z0-9]{6})(\s+H\s*)$/.exec(line);
    const aliases = new Set(locatorAliases.values());
    let result: string;
    if (received !== null) {
      result = `${received[1]}${masked(received[2] ?? '')}`;
    } else if (signature !== null) {
      const [, before = '', stamp = '', gap = '', locator = '', end = ''] = signature;
      result = `${masked(before)}${masked(stamp)}${gap}${aliases.has(locator) ? locator : masked(locator)}${end}`;
    } else {
      result = masked(line);
    }
    if (line.trim().length >= 4 && result.trim() !== line.trim()) maskedLines.add(line.trim());
    return result;
  }

  function anonymize(body: string): string {
    let text = String(body).replace(
      /(<(?:\w+:)?UniqueID\b[^>]*\bID=")([^"]+)(")/g,
      (_, a: string, locator: string, b: string) => `${a}${aliasOf(locator)}${b}`,
    );
    for (const [locator, alias] of locatorAliases) text = text.split(locator).join(alias);
    text = text.replace(/(<(?:\w+:)?PassengerName>)([^<]*)(<\/)/g, (_, a: string, name: string, b: string) => `${a}${fakeName(decode(name))}${b}`);
    text = text.replace(/(<(?:\w+:)?Group>)([^<]*)(<\/)/g, (_, a: string, value: string, b: string) => (value === '' ? `${a}${b}` : `${a}GRUPO${b}`));
    text = text.replace(/(\bAgentSine=")([^"]*)(")/g, (_, a: string, sine: string, b: string) => `${a}${sine === 'SABRE' ? sine : 'AAA'}${b}`);
    text = text.replace(/(\bPseudoCityCode=")([^"]*)(")/g, '$1XXXX$3');
    // La dirección de la terminal (`stl:HostCommand@LNIATA`, en `session.command()`).
    text = text.replace(/(\bLNIATA=")([^"]*)(")/g, '$1XXXXXX$3');
    text = text.replace(
      /(<(?:\w+:)?Text\b[^>/]*>)([\s\S]*?)(<\/(?:\w+:)?Text>)/g,
      (_, a: string, line: string, b: string) => `${a}${encode(anonymizeLine(decode(line)))}${b}`,
    );
    return redactSecrets(text);
  }

  const maskLine = (line: string) => redactSecrets(anonymizeLine(line));

  function leaks(text: string): AnonymizerLeak[] {
    const found: AnonymizerLeak[] = [
      ...secrets.filter((secret) => text.includes(secret)).map((): AnonymizerLeak => 'secreto'),
      ...[...locatorAliases.keys()].filter((locator) => text.includes(locator)).map((): AnonymizerLeak => 'localizador'),
      ...[...realNames.keys()].filter((realName) => realName.length >= 3 && text.includes(realName)).map((): AnonymizerLeak => 'nombre'),
      ...[...maskedLines].filter((line) => text.includes(line)).map((): AnonymizerLeak => 'línea del PNR'),
      ...(/IceSess|Shared\/IDL/.test(text) ? (['token'] as const) : []),
    ];
    return [...new Set(found)];
  }

  return {
    anonymize,
    maskLine,
    maskParagraph: (lines) => lines.map(maskLine),
    aliasOf,
    leaks,
  };
}

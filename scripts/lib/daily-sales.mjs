// Lo que comparten record-daily-sales.mjs (#223) y validate-daily-sales.mjs (#261): la anonimización
// de `DailySalesSummaryRS` y el recorrido «hoy y ayer». Sin credenciales ni red: la sesión llega de
// fuera, para probarlo contra el fake de `sabre-client/testing`.

/** Campos con un dato real: cómo se reemplaza cada uno. */
const fakeAmount = (fixed) => (text) => (/\.\d+$/.test(text) ? `${fixed}.${'0'.repeat(text.split('.')[1].length)}` : String(fixed));

/** Campos que quedan tal cual: enums, códigos, fechas y horas. */
const SAFE_ELEMENTS = new Set([
  'AirlineCode',
  'Code',
  'CurrencyCode',
  'DocumentStatusCode',
  'DocumentType',
  'ErrorCode',
  'OrchestrationID',
  'Percent',
  'ReportDate',
  'SettlementType',
  'StockType',
  'System',
  'TransactionCode',
  'TransactionDateTime',
  'TransactionType',
]);
/**
 * Texto libre de un error o aviso: puede traer nombres, localizadores, firmas o importes que no
 * vienen en ningún otro campo, así que se reemplaza entero. Solo se conservan las frases fijas
 * conocidas, con sus números ya sustituidos.
 */
const MESSAGE_ELEMENTS = new Set(['Description', 'Message', 'ShortText']);
const OMITTED = 'TEXTO OMITIDO';
/** Un boleto, con o sin guion tras los 3 dígitos de la aerolínea. */
const TICKET = String.raw`(?:\d{3}-)?\d{7,}`;
/** La frase de `Incomplete`, sin nada antes ni después de la lista. */
const FAILED_TRANSACTIONS = new RegExp(String.raw`^The following are the failed transactions : \[(?:${TICKET}(?:, *${TICKET})*)?\]$`);
const SAFE_ATTRIBUTES = new Set([
  'AirlineNumber',
  'automatedRefund',
  'cardType',
  'category',
  'chunkNumber',
  'code',
  'count',
  'decimalPlace',
  'electronicDocument',
  'fop',
  'isQueryStillRunning',
  'itineraryType',
  'maxChunks',
  'messageID',
  'nonInteractive',
  'reportId',
  'seq',
  'status',
  'type',
  'version',
]);

const masked = (text) => text.replace(/\p{L}/gu, 'X').replace(/\p{N}/gu, '9');
const localName = (name) => name.slice(name.indexOf(':') + 1);

/**
 * La anonimización por estructura del «Summary»; la general (`createAnonymizer`: secretos y
 * `PassengerName`) va después, sobre su salida. `aliasOf` es el del mismo anonimizador.
 *
 * - `PnrLocator` pasa a su alias;
 * - `DocumentNumber` y `LastConjunctiveDocumentNumber` conservan los 3 dígitos de la aerolínea y el
 *   resto pasa a un consecutivo, el mismo para el mismo número (también en la frase de
 *   `Incomplete`, con o sin guion);
 * - el texto de `Message`, `Description` y `ShortText` pasa a `TEXTO OMITIDO`, salvo esa frase;
 * - los importes pasan a valores fijos con los mismos decimales; `AgentSine` a `AAA`,
 *   `AgentPseudoCity` y `PseudoCityCode` a `XXXX` y `AgencyName` a `AGENCIA`;
 * - dentro de `DailySalesSummaryRS`, un campo o atributo que no está en las listas se enmascara
 *   (letras a `X`, dígitos a `9`) y su nombre sale en `unknown()`;
 * - los CDATA y los comentarios se borran. Ellos y el texto omitido también salen en `unknown()`.
 */
export function createDailySalesScrubber(aliasOf) {
  const documents = new Map();
  const names = new Set();
  const originals = new Set();
  const unknown = new Set();

  const document = (text) => {
    if (text.length < 10) return masked(text);
    if (!documents.has(text)) documents.set(text, `${text.slice(0, 3)}${String(documents.size + 1).padStart(text.length - 3, '0')}`);
    return documents.get(text);
  };
  const replacements = {
    PnrLocator: aliasOf,
    DocumentNumber: document,
    LastConjunctiveDocumentNumber: document,
    Amount: fakeAmount(100),
    PaymentTotal: fakeAmount(100),
    PaymentAmount: fakeAmount(100),
    CashTotals: fakeAmount(1000),
    CreditTotals: fakeAmount(1000),
    CommissionTotals: fakeAmount(1000),
    AgentSine: () => 'AAA',
    AgentPseudoCity: () => 'XXXX',
    PseudoCityCode: () => 'XXXX',
    AgencyName: () => 'AGENCIA',
  };

  function scrub(xml) {
    let inside = false;
    let element = '';
    return String(xml)
      .replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/g, (dropped) => {
        unknown.add(dropped.startsWith('<!--') ? '(comentario)' : '(CDATA)');
        return '';
      })
      .replace(/<[^>]*>|[^<]+/g, (token) => {
        if (token.startsWith('<')) {
          const [, closing, name = ''] = /^<(\/?)([\w:.-]*)/.exec(token);
          if (localName(name) === 'DailySalesSummaryRS') inside = !closing && !token.endsWith('/>');
          element = closing || token.endsWith('/>') ? '' : localName(name);
          if (!inside || closing) return token;
          return token.replace(/(\s)([\w:.-]+)="([^"]*)"/g, (attribute, space, key, value) => {
            if (key === 'xmlns' || key.startsWith('xmlns:') || SAFE_ATTRIBUTES.has(localName(key))) return attribute;
            unknown.add(`${localName(name)}@${localName(key)}`);
            return `${space}${key}="${masked(value)}"`;
          });
        }
        const text = token.trim();
        if (text === '') return token;
        if (element === 'PassengerName') {
          // Lo reemplaza `anonymize` (`PASAJERO/UNO`…); aquí solo se cuenta.
          originals.add(text);
          names.add(text);
          return token;
        }
        if (Object.hasOwn(replacements, element)) {
          originals.add(text);
          return replacements[element](text);
        }
        if (!inside || SAFE_ELEMENTS.has(element)) return token;
        if (MESSAGE_ELEMENTS.has(element)) {
          if (!FAILED_TRANSACTIONS.test(text)) {
            unknown.add(`${element} (texto omitido)`);
            return token.replace(text, () => OMITTED);
          }
          return token.replace(new RegExp(TICKET, 'g'), (ticket) => {
            const number = ticket.replace('-', '');
            originals.add(number);
            const alias = document(number);
            return ticket === number ? alias : `${alias.slice(0, 3)}-${alias.slice(3)}`;
          });
        }
        unknown.add(element === '' ? '(texto suelto)' : element);
        return masked(token);
      });
  }

  /**
   * Los valores originales que siguen en `text` (los sobres ya anonimizados). Los importes y los
   * números de documento pueden ser cortos o repetirse en valores legítimos (`count="1"`), así que
   * se buscan solo los que tienen forma de dato real, como texto completo de un elemento o un
   * atributo (`0.00` está dentro de `100.00`); los números de documento, en cualquier parte.
   */
  function remaining(text) {
    return [...originals].filter((value) => {
      if (!/^[A-Z]{6}$|\/|^\d{10,}$|^\d+\.\d{2}$/.test(value) || /^(PASAJERO|AAAA)/.test(value)) return false;
      // Un importe real igual a uno de los fijos no se distingue del reemplazo: no cuenta.
      if (/^1000?\.0+$/.test(value)) return false;
      return /^\d{10,}$/.test(value) ? new RegExp(`(?<!\\d)${value}(?!\\d)`).test(text) : text.includes(`>${value}<`) || text.includes(`"${value}"`);
    });
  }

  return {
    scrub,
    remaining,
    unknown: () => [...unknown].sort(),
    counts: () => ({ documents: documents.size, passengers: names.size }),
  };
}

const ZONE = 'America/Mexico_City';

/** El día anterior a `'YYYY-MM-DD'`. */
export const dayBefore = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

const tally = (values) => values.reduce((counts, value) => ({ ...counts, [value ?? '(sin)']: (counts[value ?? '(sin)'] ?? 0) + 1 }), {});

/** Solo conteos, formatos y horas: nada del pasajero, ni localizadores, boletos o importes. */
export function summarizeDailySales(result) {
  const { transactions } = result;
  return {
    status: result.status,
    reportDate: result.reportDate,
    respondedAt: result.respondedAt,
    transactions: transactions.length,
    documentType: tally(transactions.map((t) => t.documentType)),
    transactionCode: tally(transactions.map((t) => t.transactionCode)),
    documentStatusCode: tally(transactions.map((t) => t.documentStatusCode)),
    settlementType: tally(transactions.map((t) => t.settlementType)),
    withPnrLocator: transactions.filter((t) => t.pnrLocator !== undefined).length,
    withConjunctive: transactions.filter((t) => t.lastConjunctiveDocumentNumber !== undefined).length,
    lastTransactionDateTime: transactions.map((t) => t.transactionDateTime).sort().at(-1),
    totals: result.totals.length,
    failedDocuments: result.failedDocuments?.length ?? 0,
    ...(result.deferred !== undefined && { deferred: { ...result.deferred, reportId: result.deferred.reportId !== undefined } }),
  };
}

const elements = (xml, name) => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${name}[\\s>]`, 'g'))].length;

/** CERT salvo `SABRE_ENVIRONMENT=production`. Con cualquier otro valor, `undefined`. */
export function salesEnvironment(variables) {
  const environment = variables.SABRE_ENVIRONMENT || 'sandbox';
  return environment === 'sandbox' || environment === 'production' ? environment : undefined;
}

/**
 * Abre una sesión SOAP, pide el «Summary» del día en curso (sin `date`) y el del día anterior a su
 * `ReportDate`, y la cierra aunque algo falle. Si la primera llamada falla, no hace la segunda.
 *
 * `step` es el de `createRecorder`. `options` va solo a las dos lecturas: la fixture no lleva los
 * sobres de abrir y cerrar. `raws()` da las respuestas crudas hasta el momento, para comparar el
 * resultado del SDK con el XML. `now` solo sirve si la respuesta de hoy no trae `ReportDate`.
 */
export async function readDailySales(openSession, { pccRequest = {}, step, options = {}, raws, now = new Date() }) {
  const days = [];
  const problems = [];
  const mismatches = [];
  let session;
  let closed = false;

  const read = async (label, date) => {
    const result = await step(
      label,
      () => session.reporting.dailySalesSummary({ ...pccRequest, ...(date !== undefined && { date }) }, options),
      (value) => ({ requestedDate: date, ...summarizeDailySales(value) }),
    );
    if (result === undefined) {
      problems.push(`${label}: falló`);
      return undefined;
    }
    days.push({ label, requestedDate: date, ...summarizeDailySales(result) });
    const body = raws().at(-1)?.body ?? '';
    for (const [name, read] of [['Transaction', result.transactions.length], ['SaleTotals', result.totals.length]]) {
      const sent = elements(body, name);
      if (sent !== read) mismatches.push(`${label}: el XML trae ${sent} ${name} y el SDK leyó ${read}`);
    }
    return result;
  };

  try {
    session = await step('open', openSession);
    if (session === undefined) problems.push('la sesión SOAP no se pudo abrir');
    else {
      const today = await read('today');
      if (today !== undefined) {
        const known = /^\d{4}-\d{2}-\d{2}$/.test(today.reportDate ?? '');
        const current = known ? today.reportDate : new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(now);
        if (!known) mismatches.push(`today: sin ReportDate reconocible; el día anterior sale de la hora de ${ZONE}`);
        await read('previousDay', dayBefore(current));
      }
    }
  } finally {
    if (session !== undefined) {
      closed =
        (await step('close', async () => {
          await session.close();
          return true;
        })) === true;
      if (!closed) problems.push('la sesión SOAP no se pudo cerrar');
    }
  }
  return { days, closed, problems, mismatches };
}

/**
 * La fixture solo se escribe si las dos lecturas y el cierre salieron bien y no queda ningún valor
 * original. Si no, imprime de cada paso fallido su nombre, el tipo y el código del error, sin el
 * mensaje de Sabre ni los sobres; y los resultados y hallazgos solo si no queda ningún valor
 * original. Devuelve el código de salida. `recorder` es el de `createRecorder` y `scrubber`, el de
 * `createDailySalesScrubber`.
 */
export function saveDailySales(findings, { recorder, scrubber, writeFixture, print = console.error }) {
  const { anonymize, rawBodies, results } = recorder;
  const bodies = rawBodies().map(({ body }) => anonymize(scrubber.scrub(body)));
  const clean = (value) => anonymize(JSON.stringify(value, null, 2)).replace(/\d{10,}/g, (number) => '9'.repeat(number.length));
  // Lo que se puede imprimir de `results`: el mensaje de Sabre no sale de aquí.
  const shown = results.map(({ error, ...result }) => (error === undefined ? result : { ...result, error: { name: error.name, code: error.code } }));
  const real = scrubber.remaining(`${bodies.join('\n')}\n${JSON.stringify({ findings, results: shown })}`);
  const leaked = recorder.leaks(bodies.join('\n'));
  const unsafe = real.length > 0 || leaked.length > 0;

  if (findings.problems.length === 0 && !unsafe) {
    for (const mismatch of findings.mismatches) print(`⚠️ ${mismatch}`);
    recorder.transformBodies(scrubber.scrub);
    writeFixture({ ...findings, masked: scrubber.unknown() });
    return 0;
  }
  if (!unsafe) print(clean({ results: shown, findings }));
  for (const { step, error } of shown.filter((result) => !result.ok)) {
    print(`✘ ${step}: ${[error?.name ?? 'Error', error?.code].filter(Boolean).join(' ')}`);
  }
  if (unsafe) {
    for (const value of real) print(`  queda: ${masked(value)}`);
    print(`⚠️ quedan datos reales (${[...leaked, `${real.length} valores originales`].join(', ')})`);
  }
  for (const problem of findings.problems) print(`⚠️ ${problem}`);
  print('no se escribe la fixture');
  return 1;
}

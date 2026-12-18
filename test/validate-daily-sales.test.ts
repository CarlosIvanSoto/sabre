// El recorrido y la anonimización de scripts/validate-daily-sales.mjs (#261) contra el fake de
// `sabre-client/testing`: sin Sabre.
import { describe, expect, it } from 'vitest';
import { type DailySalesTransaction, SabreLegacy } from '../src/index.js';
import { createAnonymizer, createQueueFake, type QueueFakeOptions } from '../src/testing/index.js';
import { createDailySalesScrubber, dayBefore, fictionalizeSales, readDailySales, salesEnvironment, saveDailySales } from '../scripts/lib/daily-sales.mjs';

const NOW = new Date('2026-11-12T17:14:00Z');

const sale = (overrides: Partial<DailySalesTransaction> = {}): DailySalesTransaction => ({
  documentType: 'TKT',
  transactionCode: 'SALE',
  settlementType: 'TKT',
  pnrLocator: 'QXWZRT',
  passengerName: 'APELLIDO/NOMBRE',
  documentNumber: '1392400000001',
  airline: { code: 'AM', number: '139' },
  commission: { amount: '43.21', percent: '1.0' },
  payments: { currencyCode: 'MXN', total: '4321.77', details: [{ fop: 'CA', category: 'Cash', amount: '4321.77' }] },
  agentSine: 'ZQX',
  agentPseudoCity: 'P8X1',
  transactionDateTime: '2026-11-12T11:02:00.000',
  ...overrides,
});

/** Todo lo que no debe salir ni en la consola ni en la fixture. */
const REAL = ['QXWZRT', 'APELLIDO', '1392400000001', '1392400000002', '1392400000003', '4321.77', '43.21', 'ZQX', 'P8X1', 'VIAJES SECRETOS'];

const TWO_DAYS: NonNullable<QueueFakeOptions['dailySales']> = {
  P8X1: {
    '2026-11-12': { agencyName: 'VIAJES SECRETOS', transactions: [sale({ lastConjunctiveDocumentNumber: '1392400000002' })] },
    '2026-11-11': { status: 'incomplete', failedDocuments: ['1392400000003'], transactions: [sale()] },
  },
};

interface Setup {
  dailySales?: NonNullable<QueueFakeOptions['dailySales']>;
  /** Las llamadas cuyo cuerpo contiene este texto se cortan como un fallo de red. */
  failOn?: (body: string) => boolean;
  /** Cambia las respuestas del fake: para meter texto que el fake no sabe mandar. */
  rewrite?: (response: string) => string;
  /** Producción: la fixture sale con fechas, horas y aerolíneas ficticias. */
  fictional?: boolean;
}

/** Texto libre de Sabre con datos que no vienen en ningún otro campo. */
const FREE_TEXT = 'No data for PEREZ/JUAN MR LOCZZZ sine QRS 8765.43 VI4111-1111-1111-1111';
const FREE_DATA = ['No data for', 'PEREZ', 'LOCZZZ', 'QRS', '8765.43', '4111'];

/** El recorrido más lo que el script toma de `createRecorder`, sin dist/. */
async function run({ dailySales = TWO_DAYS, failOn, rewrite, fictional }: Setup = {}) {
  const fake = createQueueFake({ now: () => NOW, dailySales });
  const legacy = new SabreLegacy({
    environment: 'sandbox',
    authVersion: 'v2',
    credentials: { username: 'V1:7971:ABCD:AA', password: 'epr-pass' },
    fetch: async (input, init) => {
      if (failOn?.(String(init?.body))) throw new TypeError('fetch failed');
      const response = await fake.fetch(input, init);
      return rewrite === undefined ? response : new Response(rewrite(await response.text()), { status: response.status, headers: response.headers });
    },
    retry: { maxRetries: 0 },
  });

  const { anonymize, aliasOf, leaks } = createAnonymizer({ secrets: ['epr-pass', 'ABCD', 'P8X1'] });
  const raws: { operation: string; body: string }[] = [];
  const results: Record<string, unknown>[] = [];
  const transforms: ((body: string) => string)[] = [];
  const textTransforms: ((text: string) => string)[] = [];
  const printed: string[] = [];
  const written: { findings: Record<string, unknown>; bodies: string[] }[] = [];
  const recorder = {
    anonymize,
    leaks,
    results,
    rawBodies: () => raws,
    transformBodies: (transform: (body: string) => string) => transforms.push(transform),
    transformFixture: (transform: (text: string) => string) => textTransforms.push(transform),
  };
  const step = async (name: string, action: () => Promise<unknown>, summarize: (value: never) => object = () => ({})) => {
    try {
      const value = await action();
      results.push({ step: name, ok: true, ...summarize(value as never) });
      return value;
    } catch (error) {
      // La misma forma que `describeError` de `createRecorder`.
      const { name: type, message, code } = error as Error & { code?: string };
      results.push({ step: name, ok: false, error: { name: type, message, ...(code !== undefined && { code }) } });
      return undefined;
    }
  };

  const findings = await readDailySales(() => legacy.openSession(), {
    pccRequest: { pcc: 'P8X1' },
    step: step as never,
    options: { onRawResponse: (raw: { operation: string; body: string }) => raws.push({ operation: raw.operation, body: raw.body }) },
    raws: () => raws,
  });
  const scrubber = createDailySalesScrubber(aliasOf);
  const code = saveDailySales(findings, {
    recorder,
    scrubber,
    print: (line: string) => printed.push(line),
    fictional,
    writeFixture: (recorded: Record<string, unknown>) =>
      written.push({ findings: recorded, bodies: raws.map((raw) => anonymize(transforms.reduce((body, transform) => transform(body), raw.body))) }),
  });
  // Lo que `writeFixture` del recorder escribiría: los hallazgos y los sobres, con las transformaciones del texto.
  const fixtureText = () =>
    textTransforms.reduce((text, transform) => transform(text), JSON.stringify({ ...written[0], reportedAt: new Date(NOW).toISOString() }, null, 2));
  return { fake, findings, code, printed: printed.join('\n'), written, scrubber, fixtureText };
}

const commands = (fake: ReturnType<typeof createQueueFake>) => fake.calls.map((call) => call.command);
const withoutReal = (text: string) => REAL.filter((value) => text.includes(value));

describe('validate-daily-sales: recorrido', () => {
  it('pide hoy sin date y ayer con el día anterior al ReportDate, en una sesión que cierra', async () => {
    const { fake, findings, code } = await run();

    expect(commands(fake)).toEqual(['open', 'dailySalesSummary', 'dailySalesSummary', 'close']);
    expect(fake.calls.filter((call) => call.command === 'dailySalesSummary')).toEqual([
      { command: 'dailySalesSummary', pcc: 'P8X1' },
      { command: 'dailySalesSummary', pcc: 'P8X1', date: '2026-11-11' },
    ]);
    expect(fake.openSessions).toBe(0);
    expect(code).toBe(0);
    expect(findings).toMatchObject({
      closed: true,
      problems: [],
      mismatches: [],
      days: [
        { label: 'today', reportDate: '2026-11-12', status: 'complete', transactions: 1, withConjunctive: 1, failedDocuments: 0 },
        { label: 'previousDay', requestedDate: '2026-11-11', status: 'incomplete', transactions: 1, failedDocuments: 1 },
      ],
    });
  });

  it('la fixture lleva solo las dos respuestas, sin ningún dato real', async () => {
    const { written } = await run();

    expect(written).toHaveLength(1);
    const { bodies, findings } = written[0]!;
    expect(bodies).toHaveLength(2);
    expect(withoutReal(bodies.join('\n') + JSON.stringify(findings))).toEqual([]);
    expect(bodies[0]).toContain('LastConjunctiveDocumentNumber>1390000000002<');
    // El mismo boleto, el mismo número falso en los dos días; el fallido, en el mensaje de error.
    expect(bodies[1]).toContain('DocumentNumber>1390000000001<');
    expect(bodies[1]).toContain('failed transactions : [1390000000003]');
    expect(bodies[1]).toContain('PnrLocator>AAAAAA<');
    expect(findings.masked).toEqual([]);
  });

  it('dos días vacíos se graban igual', async () => {
    const { findings, code, written } = await run({ dailySales: {} });

    expect(code).toBe(0);
    expect(written).toHaveLength(1);
    expect(findings.days).toMatchObject([{ transactions: 0 }, { transactions: 0 }]);
  });

  it('si la lectura de hoy falla, no pide ayer, cierra la sesión y no escribe', async () => {
    const { fake, code, written, printed } = await run({ failOn: (body) => body.includes('DailySalesSummaryRQ') });

    expect(commands(fake)).toEqual(['open', 'close']);
    expect(fake.openSessions).toBe(0);
    expect(code).toBe(1);
    expect(written).toEqual([]);
    expect(printed).toContain('no se escribe la fixture');
  });

  it('si Sabre rechaza la lectura de ayer, no escribe y el diagnóstico sale anonimizado', async () => {
    const { fake, code, written, printed } = await run({
      dailySales: { P8X1: { ...TWO_DAYS.P8X1, '2026-11-11': { errorCode: '45100', transactions: [] } } },
    });

    expect(fake.openSessions).toBe(0);
    expect(code).toBe(1);
    expect(written).toEqual([]);
    expect(printed).toContain('45100');
    expect(printed).toContain('previousDay: falló');
    expect(withoutReal(printed)).toEqual([]);
  });

  it('si la sesión no se puede abrir, no pide nada, no escribe y dice paso y tipo del error', async () => {
    const { fake, code, written, printed, findings } = await run({ failOn: (body) => body.includes('SessionCreateRQ') });

    expect(commands(fake)).toEqual([]);
    expect(findings).toMatchObject({ days: [], closed: false, problems: ['la sesión SOAP no se pudo abrir'] });
    expect(code).toBe(1);
    expect(written).toEqual([]);
    expect(printed).toContain('✘ open: SabreGatewayError');
    expect(printed).not.toContain('fetch failed');
  });

  it('del error de Sabre imprime paso, tipo y código, sin el mensaje ni los sobres', async () => {
    const { code, written, printed } = await run({
      dailySales: { P8X1: { ...TWO_DAYS.P8X1, '2026-11-11': { errorCode: '45100', transactions: [] } } },
      rewrite: (body) => body.replace('sabre-client/testing: error 45100 forzado', FREE_TEXT),
    });

    expect(code).toBe(1);
    expect(written).toEqual([]);
    expect(printed).toContain('✘ previousDay: SabreBusinessError 45100');
    expect(FREE_DATA.filter((value) => printed.includes(value))).toEqual([]);
    expect(printed).not.toContain('DailySalesSummaryRS');
  });

  it('si queda un dato real, no imprime results ni findings, y enmascara también minúsculas y acentos', () => {
    const printed: string[] = [];
    const code = saveDailySales(
      { days: [{ label: 'today', reportDate: '2026-11-12' }], closed: true, problems: ['previousDay: falló'], mismatches: [] } as never,
      {
        recorder: {
          anonymize: (text: string) => text,
          leaks: () => [],
          rawBodies: () => [],
          results: [
            { step: 'today', ok: true, reportDate: '2026-11-12' },
            { step: 'previousDay', ok: false, error: { name: 'SabreBusinessError', message: FREE_TEXT, code: '45100' } },
          ],
          transformBodies: () => {},
        } as never,
        scrubber: { scrub: (xml: string) => xml, remaining: () => ['Peña/José'], unknown: () => [] } as never,
        writeFixture: () => expect.unreachable('no debe escribir'),
        print: (line: string) => printed.push(line),
      },
    );
    const output = printed.join('\n');

    expect(code).toBe(1);
    expect(output).toContain('✘ previousDay: SabreBusinessError 45100');
    expect(output).toContain('quedan datos reales');
    expect(output).toContain('queda: XXXX/XXXX');
    expect(output).not.toContain('2026-11-12');
    expect(FREE_DATA.filter((value) => output.includes(value))).toEqual([]);
  });

  it('el texto libre de un aviso no llega a la fixture', async () => {
    const warning = `<stl:Warning><stl:Message>${FREE_TEXT}</stl:Message></stl:Warning>`;
    const { code, written } = await run({ rewrite: (body) => body.replace('</stl:Results>', `${warning}</stl:Results>`) });

    expect(code).toBe(0);
    const { bodies, findings } = written[0]!;
    expect(bodies[0]).toContain('<stl:Message>TEXTO OMITIDO</stl:Message>');
    expect(FREE_DATA.filter((value) => bodies.join('\n').includes(value))).toEqual([]);
    expect(findings.masked).toEqual(['Message (texto omitido)']);
  });

  it('si el cierre falla, no escribe', async () => {
    const { code, written, printed } = await run({ failOn: (body) => body.includes('SessionCloseRQ') });

    expect(code).toBe(1);
    expect(written).toEqual([]);
    expect(printed).toContain('la sesión SOAP no se pudo cerrar');
  });

  it('avisa si el XML trae más transacciones de las que leyó el SDK', async () => {
    const session = {
      reporting: {
        dailySalesSummary: async () => ({ status: 'complete', reportDate: '2026-11-12', respondedAt: '', transactions: [], totals: [] }),
      },
      close: async () => {},
    };
    const findings = await readDailySales(async () => session as never, {
      step: (async (_name: string, action: () => Promise<unknown>) => action()) as never,
      raws: () => [{ body: '<asr:Transaction nonInteractive="false"><asr:TransactionDateTime/></asr:Transaction>' }],
    });

    expect(findings.mismatches).toEqual([
      'today: el XML trae 1 Transaction y el SDK leyó 0',
      'previousDay: el XML trae 1 Transaction y el SDK leyó 0',
    ]);
  });
});

describe('validate-daily-sales: anonimización', () => {
  const report = (inner: string) => `<asr:DailySalesSummaryRS xmlns:asr="urn:x" version="1.2.2">${inner}</asr:DailySalesSummaryRS>`;

  it('dentro del reporte, enmascara lo que no conoce y dice su nombre', () => {
    const scrubber = createDailySalesScrubber(() => 'AAAAAA');
    const xml = `<Header>Fuera 123</Header>${report('<asr:TourCode origin="MX9">Abc-12</asr:TourCode>')}`;

    expect(scrubber.scrub(xml)).toBe(`<Header>Fuera 123</Header>${report('<asr:TourCode origin="XX9">XXX-99</asr:TourCode>')}`);
    expect(scrubber.unknown()).toEqual(['TourCode', 'TourCode@origin']);
  });

  it('detecta un valor original que quedó en otro sitio', () => {
    const scrubber = createDailySalesScrubber(() => 'AAAAAA');
    scrubber.scrub(report('<asr:PnrLocator>QXWZRT</asr:PnrLocator><asr:DocumentNumber>1392400000001</asr:DocumentNumber>'));

    expect(scrubber.remaining('<x>QXWZRT</x> ticket 1392400000001.')).toEqual(['QXWZRT', '1392400000001']);
    expect(scrubber.remaining('<x>AAAAAA</x>')).toEqual([]);
  });

  it('un importe real igual a uno fijo no cuenta como fuga', () => {
    const scrubber = createDailySalesScrubber(() => 'AAAAAA');
    const out = scrubber.scrub(report('<asr:Amount>100.00</asr:Amount><asr:CashTotals>100.00</asr:CashTotals>'));

    expect(scrubber.remaining(out)).toEqual([]);
  });

  it('reemplaza entero el texto libre de Message, Description y ShortText, y lo dice', () => {
    const scrubber = createDailySalesScrubber(() => 'AAAAAA');
    const tags = ['Description', 'Message', 'ShortText'];
    const fields = (value: string) => tags.map((tag) => `<asr:${tag}>${value}</asr:${tag}>`).join('');

    expect(scrubber.scrub(report(fields(FREE_TEXT)))).toBe(report(fields('TEXTO OMITIDO')));
    expect(scrubber.unknown()).toEqual(['Description (texto omitido)', 'Message (texto omitido)', 'ShortText (texto omitido)']);
  });

  it('de la frase del Incomplete no conserva nada si trae algo más', () => {
    const scrubber = createDailySalesScrubber(() => 'AAAAAA');
    const message = 'The following are the failed transactions : [1392400000001] PEREZ/JUAN';

    expect(scrubber.scrub(report(`<asr:Message>${message}</asr:Message>`))).toBe(report('<asr:Message>TEXTO OMITIDO</asr:Message>'));
  });

  it('un boleto con guion en el Incomplete se reemplaza entero, con el alias de su DocumentNumber', () => {
    const scrubber = createDailySalesScrubber(() => 'AAAAAA');
    const phrase = (list: string) => `<asr:Message>The following are the failed transactions : [${list}]</asr:Message>`;
    const number = (value: string) => `<asr:DocumentNumber>${value}</asr:DocumentNumber>`;
    const xml = report(phrase('139-2400000009, 139-2400000001') + number('1392400000001'));

    expect(scrubber.scrub(xml)).toBe(report(phrase('139-0000000001, 139-0000000002') + number('1390000000002')));
    expect(scrubber.remaining('ticket 1392400000009')).toEqual(['1392400000009']);
  });

  it('cuenta en masked el CDATA y los comentarios que borra', () => {
    const scrubber = createDailySalesScrubber(() => 'AAAAAA');

    expect(scrubber.scrub(report('<asr:ShortText><![CDATA[PEREZ]]></asr:ShortText><!-- JUAN -->'))).toBe(report('<asr:ShortText></asr:ShortText>'));
    expect(scrubber.unknown()).toEqual(['(CDATA)', '(comentario)']);
  });

  it('usa CERT salvo SABRE_ENVIRONMENT=production, y rechaza cualquier otro valor', () => {
    expect([{}, { SABRE_ENVIRONMENT: '' }, { SABRE_ENVIRONMENT: 'sandbox' }].map(salesEnvironment)).toEqual(['sandbox', 'sandbox', 'sandbox']);
    expect(salesEnvironment({ SABRE_ENVIRONMENT: 'production' })).toBe('production');
    expect([{ SABRE_ENVIRONMENT: 'prod' }, { SABRE_ENVIRONMENT: 'PRODUCTION' }].map(salesEnvironment)).toEqual([undefined, undefined]);
  });

  it('dayBefore cruza el mes y el año', () => {
    expect([dayBefore('2026-12-01'), dayBefore('2027-01-01')]).toEqual(['2026-11-30', '2026-12-31']);
  });
});

describe('validate-daily-sales: fechas, horas y aerolíneas ficticias en producción (#308)', () => {
  const REAL_DATES = ['2026-11-12', '2026-11-11'];

  it('con fictional, la fixture sale sin el día, la hora ni la aerolínea reales y con los días consecutivos', async () => {
    const { code, fixtureText } = await run({ fictional: true });
    const text = fixtureText();

    expect(code).toBe(0);
    for (const real of [...REAL_DATES, '11:02', '2026-11-12T17:14', 'AirlineNumber=\\"139\\">AM<', 'DocumentNumber>139', '[139']) expect(text).not.toContain(real);
    expect(text).toContain('<asr:ReportDate>2026-03-12<');
    expect(text).toContain('failed transactions : [9900000000003]');
    expect(text).toContain('AirlineNumber=\\"990\\">XX<');
    expect(text).toContain('DocumentNumber>9900000000001<');
    expect(text).toContain('"reportedAt": "2026-03-13T03:00:00.000Z"');
  });

  it('sin fictional (CERT), la fixture conserva lo que trae', async () => {
    const { fixtureText } = await run();

    expect(fixtureText()).toContain('<asr:ReportDate>2026-11-12<');
    expect(fixtureText()).toContain('AirlineNumber=\\"139\\">AM<');
  });

  it('conserva el orden, y la hora del sobre es posterior a todas las ventas', () => {
    const body = (date: string, times: string[]) => times.map((time) => `<ns2:TransactionDateTime>${date}T${time}:00.000</ns2:TransactionDateTime>`).join('');
    const text = [
      `<eb:Timestamp>2026-12-18T00:48:43</eb:Timestamp>`,
      body('2026-12-17', ['17:37', '10:16', '14:27']),
      body('2026-12-16', ['20:46', '16:41']),
      body('2026-07-16', ['13:34']),
      body('2026-12-10', ['19:24']),
      `"respondedAt": "2026-12-18T00:48:43Z", "recordedAt": "2026-12-18"`,
    ].join('\n');

    const out = fictionalizeSales(text, { today: '2026-12-17' });
    const times = (date: string) => [...out.matchAll(new RegExp(`${date}T(\\d{2}:\\d{2})`, 'g'))].map((match) => match[1]);

    const today = times('2026-03-12') as string[];
    expect(today[1]! < today[2]! && today[2]! < today[0]!).toBe(true);
    const yesterday = times('2026-03-11') as string[];
    expect(yesterday[1]! < yesterday[0]!).toBe(true);
    expect(out).toContain('<eb:Timestamp>2026-03-13T03:00:00</eb:Timestamp>');
    expect(out).toContain('"respondedAt": "2026-03-13T03:00:00Z", "recordedAt": "2026-03-13"');
    // Los boletos viejos de los reembolsos quedan en fechas lejanas y distintas, y en su orden.
    expect(out).toMatch(/2026-03-09T\d{2}:\d{2}/);
    expect(out).toMatch(/2026-02-2\d?T\d{2}:\d{2}/);
    expect(out).not.toMatch(/2026-(07|12)-/);
  });
});

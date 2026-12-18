// El recorrido y la anonimización de scripts/validate-daily-sales.mjs (#261) contra el fake de
// `sabre-client/testing`: sin Sabre.
import { describe, expect, it } from 'vitest';
import { type DailySalesTransaction, SabreLegacy } from '../src/index.js';
import { createAnonymizer, createQueueFake, type QueueFakeOptions } from '../src/testing/index.js';
import { createDailySalesScrubber, dayBefore, readDailySales, saveDailySales } from '../scripts/lib/daily-sales.mjs';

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
}

/** El recorrido más lo que el script toma de `createRecorder`, sin dist/. */
async function run({ dailySales = TWO_DAYS, failOn }: Setup = {}) {
  const fake = createQueueFake({ now: () => NOW, dailySales });
  const legacy = new SabreLegacy({
    environment: 'sandbox',
    authVersion: 'v2',
    credentials: { username: 'V1:7971:ABCD:AA', password: 'epr-pass' },
    fetch: async (input, init) => {
      if (failOn?.(String(init?.body))) throw new TypeError('fetch failed');
      return fake.fetch(input, init);
    },
    retry: { maxRetries: 0 },
  });

  const { anonymize, aliasOf, leaks } = createAnonymizer({ secrets: ['epr-pass', 'ABCD', 'P8X1'] });
  const raws: { operation: string; body: string }[] = [];
  const results: Record<string, unknown>[] = [];
  const transforms: ((body: string) => string)[] = [];
  const printed: string[] = [];
  const written: { findings: Record<string, unknown>; bodies: string[] }[] = [];
  const recorder = {
    anonymize,
    leaks,
    results,
    rawBodies: () => raws,
    transformBodies: (transform: (body: string) => string) => transforms.push(transform),
  };
  const step = async (name: string, action: () => Promise<unknown>, summarize: (value: never) => object = () => ({})) => {
    try {
      const value = await action();
      results.push({ step: name, ok: true, ...summarize(value as never) });
      return value;
    } catch (error) {
      results.push({ step: name, ok: false, error: (error as Error).message });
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
    writeFixture: (recorded: Record<string, unknown>) =>
      written.push({ findings: recorded, bodies: raws.map((raw) => anonymize(transforms.reduce((body, transform) => transform(body), raw.body))) }),
  });
  return { fake, findings, code, printed: printed.join('\n'), written, scrubber };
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

  it('dayBefore cruza el mes y el año', () => {
    expect([dayBefore('2026-12-01'), dayBefore('2027-01-01')]).toEqual(['2026-11-30', '2026-12-31']);
  });
});

// scripts/validate-tickets.mjs (#260) sin Sabre: los candados, el recorrido contra el fake de
// sabre-client/testing, lo que queda pendiente si algo falla, la limpieza y la anonimización.
import { describe, expect, it } from 'vitest';
import { Sabre } from '../src/index.js';
import { createAnonymizer } from '../src/testing/anonymize.js';
import { createQueueFake, type QueueFakeOptions } from '../src/testing/index.js';
import getBooking from './fixtures/w4.sandbox-void-by-cancel-get-booking.json';
import {
  buildCreateRequest,
  CONFIRM_CLEANUP,
  CONFIRM_RUN,
  createRecordingFetch,
  describePlan,
  maskForConsole,
  parsePending,
  resolvePlan,
  runCleanup,
  runTickets,
  scrubFixture,
} from '../scripts/lib/validate-tickets.mjs';
import { config } from './helpers.js';

const env = { SABRE_TARGET_PCC: 'ZZ9Z', SABRE_AGENCY_CUSTOMER_NUMBER: '0000000000' };
const FLIGHTS = { flights: [{ flightNumber: 948, airlineCode: 'DL' }] };

interface State {
  confirmationId: string;
  targetPcc?: string;
  stage?: string;
  tickets: string[];
}

function setup(variant: string, options: QueueFakeOptions = {}, wrap: (inner: typeof fetch) => typeof fetch = (inner) => inner) {
  const fake = createQueueFake(options);
  const recorder = createRecordingFetch(wrap(fake.fetch));
  const sabre = new Sabre(config({ fetch: recorder.fetch as typeof fetch, retry: { maxRetries: 0 } }));
  const steps: Array<{ name: string; value: any }> = [];
  const saved: State[] = [];
  let file: State | undefined;
  const pending = {
    save: (state: State) => {
      file = structuredClone(state);
      saved.push(file);
    },
    clear: () => {
      file = undefined;
    },
  };
  const plan = resolvePlan({ ...env, SABRE_TICKETS_VOID: variant }) as any;
  const common = { sabre, pending, step: (name: string, value: unknown) => void steps.push({ name, value }), sleep: async () => {} };
  return {
    steps,
    saved,
    file: () => file,
    exchanges: recorder.exchanges,
    operations: () => fake.calls.map((call) => call.command).filter((command) => command !== 'token' && command !== 'getBooking'),
    run: () => runTickets({ ...common, plan, createRequest: buildCreateRequest(plan, FLIGHTS) } as any),
    cleanup: (state: State) => runCleanup({ ...common, state } as any),
  };
}

describe('candados', () => {
  it('se niega a correr contra producción', () => {
    expect(resolvePlan({ ...env, SABRE_ENVIRONMENT: 'production', SABRE_TICKETS_CONFIRM: CONFIRM_RUN }).error).toMatch(/nunca en producción/);
    expect(resolvePlan(env, ['--env-file=.env.production']).error).toMatch(/producción/);
    expect(resolvePlan({ ...env, SABRE_ENVIRONMENT: 'sandbox' }, ['--env-file=.env']).error).toBeUndefined();
  });

  it('el fetch no manda nada fuera del host de CERT', async () => {
    let sent = 0;
    const { fetch } = createRecordingFetch(async () => {
      sent += 1;
      return new Response('{}');
    });
    await expect(fetch('https://api.platform.sabre.com/v1/trip/orders/getBooking', {})).rejects.toThrow(/no es CERT/);
    await expect(fetch('https://api.cert.platform.sabre.com.example.com/', {})).rejects.toThrow(/no es CERT/);
    expect(sent).toBe(0);
    await fetch('https://api.cert.platform.sabre.com/v1/trip/orders/getBooking', { body: '{}' });
    expect(sent).toBe(1);
  });

  it('sin la confirmación exacta no queda confirmado, y la de emitir no sirve para limpiar', () => {
    expect(resolvePlan(env)).toMatchObject({ step: 'run', variant: 'tickets', passengers: 1, confirmed: false });
    expect(resolvePlan({ ...env, SABRE_TICKETS_CONFIRM: CONFIRM_RUN })).toMatchObject({ confirmed: true });
    expect(resolvePlan({ ...env, SABRE_TICKETS_CONFIRM: 'si' }).error).toMatch(/exactamente/);
    expect(resolvePlan({ SABRE_TICKETS_STEP: 'cleanup', SABRE_TICKETS_CONFIRM: CONFIRM_RUN }).error).toMatch(CONFIRM_CLEANUP);
    expect(resolvePlan({ SABRE_TICKETS_STEP: 'cleanup', SABRE_TICKETS_CONFIRM: CONFIRM_CLEANUP })).toEqual({ step: 'cleanup', confirmed: true });
  });

  it('exige el PCC emisor y el DK, y valida lo demás', () => {
    expect(resolvePlan({}).error).toMatch(/SABRE_TARGET_PCC/);
    expect(resolvePlan({ SABRE_TARGET_PCC: 'ZZ9Z' }).error).toMatch(/SABRE_AGENCY_CUSTOMER_NUMBER/);
    expect(resolvePlan({ ...env, SABRE_TICKETS_VOID: 'toString' }).error).toMatch(/tickets, cancel, partial/);
    expect(resolvePlan({ ...env, SABRE_TICKETS_PRINTER_PROFILE: '0' }).error).toMatch(/1 a 99/);
    expect(resolvePlan({ ...env, SABRE_TICKETS_COMMISSION_PERCENT: '5' }).error).toMatch(/0\.00/);
  });

  it('el plan dice cuántos boletos emite', () => {
    expect(describePlan(resolvePlan({ ...env, SABRE_TICKETS_VOID: 'partial' })).join('\n')).toMatch(/emite 2 boleto/);
    expect(describePlan({ step: 'cleanup' }).join('\n')).toMatch(/no crea reservas ni emite/);
  });

  it('el PNR pendiente solo se acepta si es de CERT y está completo', () => {
    const state = { environment: 'sandbox', confirmationId: 'ABCDEF', tickets: ['9990000000001'] };
    expect(parsePending(JSON.stringify(state))).toEqual(state);
    expect(parsePending(JSON.stringify({ environment: 'sandbox', confirmationId: 'ABCDEF' }))).toMatchObject({ tickets: [] });
    expect(parsePending(JSON.stringify({ ...state, environment: 'production' })).error).toMatch(/CERT/);
    expect(parsePending(JSON.stringify({ ...state, tickets: ['1'] })).error).toMatch(/13/);
    expect(parsePending('{').error).toMatch(/JSON/);
  });
});

describe('recorrido', () => {
  it('tickets: emite, verifica, anula con tickets.void y cancela', async () => {
    const t = setup('tickets');
    await expect(t.run()).resolves.toEqual({ ok: true, clean: true });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'voidTickets', 'cancelBooking']);
    expect(t.saved.map((state) => state.stage)).toEqual(expect.arrayContaining(['reserva-creada', 'emision-enviada', 'emitido', 'anulado']));
    expect(t.file()).toBeUndefined();
    expect(t.steps.find(({ name }) => name === 'verify (0 s)')?.value).toMatchObject({ status: 'issued' });
    expect(t.steps.find(({ name }) => name === 'verify-despues-del-void')?.value).toMatchObject({ status: 'notFound' });
    expect(t.exchanges.find((e) => e.operation === 'fulfillFlightTickets')?.request).toEqual({
      confirmationId: 'FAKEAA',
      targetPcc: 'ZZ9Z',
      fulfillments: [{ payment: { primaryFormOfPayment: 1 }, ticketingQualifiers: { commissionPercentage: '0.00' } }],
      formsOfPayment: [{ type: 'CASH' }],
      designatePrinters: [{ profileNumber: 1 }],
      acceptPriceChanges: false,
      priceQuoteExpirationMethod: 'Quit',
    });
  });

  it('cancel: anula y cancela en una sola llamada', async () => {
    const t = setup('cancel');
    await expect(t.run()).resolves.toEqual({ ok: true, clean: true });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'cancelBooking']);
    expect(t.file()).toBeUndefined();
  });

  it('el boleto queda guardado antes de anular', async () => {
    const t = setup('tickets', {}, (inner) => async (input, init) => {
      if (String(input).endsWith('voidFlightTickets')) expect(t.file()).toMatchObject({ stage: 'emitido', tickets: ['9990000000001'] });
      if (String(input).endsWith('fulfillFlightTickets')) expect(t.file()).toMatchObject({ stage: 'emision-enviada' });
      return inner(input, init);
    });
    await expect(t.run()).resolves.toMatchObject({ ok: true });
  });

  it('emisión incierta con boleto visible: lo encuentra con verify, lo anula y no vuelve a emitir', async () => {
    const t = setup('tickets', { ticketing: { fulfill: [{ uncertain: 'TRANSPORT' }] } });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: true });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'voidTickets', 'cancelBooking']);
  });

  it('emisión incierta sin boleto visible: no cancela y deja el pendiente; la limpieza lo cierra', async () => {
    const t = setup('tickets', { ticketing: { fulfill: [{ uncertain: 'FULFILLMENT_NOT_CONFIRMED' }] } });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    expect(t.operations()).toEqual(['createBooking', 'fulfill']);
    expect(t.file()).toMatchObject({ confirmationId: 'FAKEAA', targetPcc: 'ZZ9Z', stage: 'emision-incierta', tickets: [] });

    await expect(t.cleanup(t.file()!)).resolves.toEqual({ ok: true, clean: true });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'cancelBooking']);
    expect(t.file()).toBeUndefined();
  });

  it.each(['INVALID_TICKET_STOCK', 'COMMISSION_REQUIRED', 'HARDCOPY_PRINTER', 'SECURE_FLIGHT'] as const)('%s: Sabre dice que no emitió, cancela sin VOID', async (downline) => {
    const t = setup('cancel', { ticketing: { fulfill: [{ downline }] } });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: true });
    expect(t.exchanges.find((e) => e.operation === 'cancelBooking')?.request).not.toHaveProperty('flightTicketOperation');
  });

  it('un rechazo de la emisión cancela la reserva', async () => {
    const t = setup('tickets', { ticketing: { fulfill: [{ error: 'PRICE_MISMATCH' }] } });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: true });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'cancelBooking']);
  });

  it('boleto emitido que no está en la reserva: se anula por número antes de cancelar', async () => {
    const t = setup('cancel', { ticketing: { fulfill: [{ uncertain: 'NOT_COMMITTED' }], void: [{ uncertain: 'DOWNLINE_SERVICE_ERROR', voided: false }] } });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: true });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'cancelBooking', 'voidTickets', 'cancelBooking']);
  });

  it('void incierto que sí se hizo: lo ve en la reserva y no lo repite', async () => {
    const t = setup('tickets', { ticketing: { void: [{ uncertain: 'GATEWAY_5XX' }] } });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: true });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'voidTickets', 'cancelBooking']);
  });

  it('si el void falla dos veces, la reserva queda viva con su boleto; la limpieza la cierra', async () => {
    const no = { uncertain: 'DOWNLINE_SERVICE_ERROR', voided: false } as const;
    const t = setup('cancel', { ticketing: { void: [no, no] } });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'cancelBooking', 'voidTickets']);
    expect(t.file()).toMatchObject({ stage: 'emitido', tickets: ['9990000000001'] });

    await expect(t.cleanup(t.file()!)).resolves.toEqual({ ok: true, clean: true });
    expect(t.operations().slice(4)).toEqual(['voidTickets', 'cancelBooking']);
  });

  it('un corte de red en Create avisa que pudo quedar una reserva', async () => {
    const t = setup('tickets', {}, (inner) => async (input, init) => {
      if (String(input).endsWith('createBooking')) throw new TypeError('fetch failed');
      return inner(input, init);
    });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    expect(t.steps.at(-1)).toMatchObject({ name: 'aviso' });
  });
});

describe('partial (Q-158)', () => {
  // El fake emite un boleto por reserva: el segundo se agrega a las respuestas de Fulfill y de Get, y
  // el void se simula aquí para decidir qué pasa con el boleto 1.
  function partial(voidsFirst: boolean) {
    const [one, two] = ['9990000000001', '9990000000002'];
    const voided = new Set<string>();
    const t = setup('partial', {}, (inner) => async (input, init) => {
      const url = String(input);
      if (url.endsWith('voidFlightTickets')) {
        const { tickets } = JSON.parse(String(init?.body)) as { tickets: string[] };
        if (tickets.length === 1) {
          voided.add(tickets[0]!);
          return Response.json({ voidedTickets: tickets });
        }
        if (voidsFirst) voided.add(one!);
        return Response.json({ ...(voidsFirst ? { voidedTickets: [one] } : {}), errors: [{ category: 'CANCELLATION_ERROR', type: 'UNABLE_TO_VOID_TICKET', description: 'Unable to void ticket.' }] });
      }
      const response = await inner(input, init);
      if (!/(fulfillFlightTickets|getBooking)$/.test(url)) return response;
      const body = await response.json();
      const key = url.endsWith('getBooking') ? 'flightTickets' : 'tickets';
      const [ticket] = body[key];
      if (ticket === undefined) return Response.json(body);
      body[key] = [one, two].map((number) => ({ ...ticket, number, ticketStatusCode: voided.has(number!) ? 'TV' : 'TE' }));
      return Response.json(body);
    });
    const voids = () => t.exchanges.filter((e) => e.operation === 'voidFlightTickets').map((e) => e.request);
    return { t, voids, one, two };
  }

  it('con rollback o rechazo, anula el boleto 1 aparte', async () => {
    const { t, voids, one, two } = partial(false);
    await expect(t.run()).resolves.toEqual({ ok: true, clean: true });
    expect(voids()).toMatchObject([{ tickets: [two] }, { tickets: [one, two], errorHandlingPolicy: 'HALT_ON_ERROR' }, { tickets: [one] }]);
    expect(t.steps.find(({ name }) => name === 'q158')?.value).toEqual({ reportadoComoAnulado: false, anuladoEnLaReserva: false });
  });

  it('si el boleto 1 quedó anulado, no lo vuelve a pedir', async () => {
    const { t, voids } = partial(true);
    await expect(t.run()).resolves.toEqual({ ok: true, clean: true });
    expect(voids()).toHaveLength(2);
    expect(t.steps.find(({ name }) => name === 'q158')?.value).toEqual({ reportadoComoAnulado: true, anuladoEnLaReserva: true });
  });

  it('si solo se emitió un boleto, lo anula y lo dice', async () => {
    const t = setup('partial');
    await expect(t.run()).resolves.toEqual({ ok: false, clean: true });
    expect(t.steps.find(({ name }) => name === 'q158')?.value.omitido).toMatch(/hay 1/);
  });
});

describe('anonimización', () => {
  it('tapa localizadores, boletos, PCC y datos personales', () => {
    const raw = JSON.parse(
      JSON.stringify(getBooking)
        .replaceAll('PGOUGE', 'QWERTY')
        .replaceAll('0060000000001', '0061234567890')
        .replaceAll('$0000000002', '$1234567890')
        .replaceAll('"TEST"', '"JUANA"')
        .replaceAll('"XXXX"', '"ZZ9Z"'),
    );
    const steps = [{ step: 'error', value: { message: 'Ticket 0061234567890 in QWERTY at ZZ9Z' } }];
    const { text, leaks } = scrubFixture({ steps, raw }, { anonymizer: createAnonymizer({ secrets: ['ZZ9Z'] }), tickets: ['0061234567890'] });
    expect(leaks).toEqual([]);
    expect(text).not.toMatch(/QWERTY|GNSIC4|1234567890|JUANA|ZZ9Z/);
    expect(text).toContain('0060000000001');
    expect(text).toContain('DL$0000000001');
    expect(JSON.parse(text).raw.afterFulfill.response.body.flights[0].flightNumber).toBe(raw.afterFulfill.response.body.flights[0].flightNumber);
  });

  it('la consola no muestra boletos completos ni el localizador', () => {
    expect(maskForConsole({ number: '0061234567890', id: 'QWERTY' }, 'QWERTY')).toBe('{"number":"…7890","id":"<PNR>"}');
  });
});

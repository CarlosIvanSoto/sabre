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
  CONFIRM_CLOSE,
  CONFIRM_RUN,
  createPendingFile,
  createRecordingFetch,
  describePlan,
  maskForConsole,
  MAX_CREATE_ATTEMPTS,
  parsePending,
  pickOptions,
  resolvePlan,
  runCleanup,
  runTickets,
  scrubFixture,
} from '../scripts/lib/validate-tickets.mjs';
import { config } from './helpers.js';

// Sin tipos de Node en el typecheck: se importan por una ruta en variable, como en dist.test.ts.
const [fsPath, osPath] = ['node:fs', 'node:os'];
const { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = (await import(/* @vite-ignore */ fsPath!)) as {
  mkdtempSync: (prefix: string) => string;
  readdirSync: (path: string) => string[];
  readFileSync: (path: string, encoding: 'utf8') => string;
  rmSync: (path: string, options: { recursive: boolean }) => void;
  writeFileSync: (path: string, text: string) => void;
};
const { tmpdir } = (await import(/* @vite-ignore */ osPath!)) as { tmpdir: () => string };

const MARK = { script: 'validate-tickets', environment: 'sandbox' };
const env = { SABRE_TARGET_PCC: 'ZZ9Z', SABRE_AGENCY_CUSTOMER_NUMBER: '0000000000' };
const FLIGHTS = { flights: [{ flightNumber: 948, airlineCode: 'DL' }] };

interface State {
  confirmationId: string;
  targetPcc?: string;
  passengers?: number;
  stage?: string;
  tickets: string[];
  voided?: string[];
}

/** Cambia las respuestas de Get Booking; `edit` modifica el cuerpo. */
const editGet =
  (edit: (body: any) => void) =>
  (inner: typeof fetch): typeof fetch =>
  async (input, init) => {
    const response = await inner(input, init);
    if (!String(input).endsWith('getBooking')) return response;
    const body = await response.json();
    edit(body);
    return Response.json(body);
  };

function setup(variant: string, options: QueueFakeOptions = {}, wrap: (inner: typeof fetch) => typeof fetch = (inner) => inner) {
  const fake = createQueueFake(options);
  const recorder = createRecordingFetch(wrap(fake.fetch));
  const sabre = new Sabre(config({ fetch: recorder.fetch as typeof fetch, retry: { maxRetries: 0 } }));
  const steps: Array<{ name: string; value: any }> = [];
  const saved: State[] = [];
  let file: State | undefined;
  let archived: State | undefined;
  const pending = {
    save: (state: State) => {
      file = structuredClone(state);
      saved.push(file);
    },
    clear: () => {
      file = undefined;
    },
    archive: (extra: object) => {
      archived = { ...file!, ...extra };
      file = undefined;
      return 'archivado.json';
    },
  };
  const plan = resolvePlan({ ...env, SABRE_TICKETS_VOID: variant }) as any;
  const common = { sabre, pending, step: (name: string, value: unknown) => void steps.push({ name, value }), sleep: async () => {} };
  return {
    steps,
    saved,
    pending,
    file: () => file,
    archived: () => archived,
    exchanges: recorder.exchanges,
    operations: () => fake.calls.map((call) => call.command).filter((command) => command !== 'token' && command !== 'getBooking'),
    run: (extra: object = {}) => runTickets({ ...common, plan, createRequest: buildCreateRequest(plan, FLIGHTS), ...extra } as any),
    cleanup: (state: State, close = false) => runCleanup({ ...common, state: structuredClone(state), close } as any),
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
    expect(resolvePlan({ SABRE_TICKETS_STEP: 'cleanup', SABRE_TICKETS_CONFIRM: CONFIRM_CLEANUP })).toEqual({ step: 'cleanup', confirmed: true, close: false });
    expect(resolvePlan({ SABRE_TICKETS_STEP: 'cleanup', SABRE_TICKETS_CONFIRM: CONFIRM_CLOSE })).toEqual({ step: 'cleanup', confirmed: true, close: true });
    expect(resolvePlan({ SABRE_TICKETS_STEP: 'cleanup' })).toEqual({ step: 'cleanup', confirmed: false, close: false });
    expect(resolvePlan({ ...env, SABRE_TICKETS_CONFIRM: CONFIRM_CLOSE }).error).toMatch(CONFIRM_RUN);
  });

  it('exige el PCC emisor y el DK, y valida lo demás', () => {
    expect(resolvePlan({}).error).toMatch(/SABRE_TARGET_PCC/);
    expect(resolvePlan({ SABRE_TARGET_PCC: 'ZZ9Z' }).error).toMatch(/SABRE_AGENCY_CUSTOMER_NUMBER/);
    expect(resolvePlan({ ...env, SABRE_TICKETS_VOID: 'toString' }).error).toMatch(/tickets, cancel, partial/);
    expect(resolvePlan({ ...env, SABRE_TICKETS_PRINTER_PROFILE: '0' }).error).toMatch(/1 a 99/);
    expect(resolvePlan({ ...env, SABRE_TICKETS_COMMISSION_PERCENT: '5' }).error).toMatch(/0\.00/);
    expect(resolvePlan({ ...env, SABRE_BOOKING_CARRIER: 'delta' }).error).toMatch(/SABRE_BOOKING_CARRIER/);
    expect(resolvePlan({ ...env, SABRE_BOOKING_CARRIER: 'DL' })).toMatchObject({ carrier: 'DL' });
    expect(resolvePlan(env)).toMatchObject({ carrier: undefined });
  });

  it('el plan dice la aerolínea y cuántos Create intenta', () => {
    const text = describePlan(resolvePlan({ ...env, SABRE_BOOKING_CARRIER: 'DL' })).join('\n');
    expect(text).toMatch(/solo vuelos DL/);
    expect(text).toMatch(/hasta 3 intentos de Create/);
  });

  it('el plan dice cuántos boletos emite', () => {
    expect(describePlan(resolvePlan({ ...env, SABRE_TICKETS_VOID: 'partial' })).join('\n')).toMatch(/emite 2 boleto/);
    expect(describePlan({ step: 'cleanup' }).join('\n')).toMatch(/no crea reservas ni emite/);
    // D1: en CERT no hay cómo comprobar que no queden boletos; el cierre no promete una revisión.
    const close = describePlan({ step: 'cleanup', close: true }).join('\n');
    expect(close).toMatch(/no hay forma de comprobar/);
    expect(close).toMatch(/asume el riesgo de dejar un boleto de CERT sin anular/);
    expect(close).not.toMatch(/a mano/);
  });

  it('el PNR pendiente solo se acepta si es de este script, de CERT y está completo', () => {
    const state = { ...MARK, confirmationId: 'ABCDEF', passengers: 1, stage: 'emitido', tickets: ['9990000000001'], voided: [] };
    const errorOf = (change: object) => parsePending(JSON.stringify({ ...state, ...change })).error;
    expect(parsePending(JSON.stringify(state))).toEqual(state);
    expect(errorOf({ environment: 'production' })).toMatch(/CERT/);
    expect(errorOf({ tickets: ['1'] })).toMatch(/13/);
    expect(errorOf({ tickets: undefined })).toMatch(/13/);
    expect(errorOf({ voided: ['1'] })).toMatch(/13/);
    expect(errorOf({ passengers: undefined })).toMatch(/pasajeros/);
    expect(errorOf({ stage: 'otra' })).toMatch(/etapa/);
    expect(errorOf({ confirmationId: 'x' })).toMatch(/localizador válido/);
    expect(parsePending('{').error).toMatch(/JSON/);
    // El de record-w4-cert.mjs y compañía: la limpieza cancelaría una reserva ajena.
    expect(parsePending(JSON.stringify({ environment: 'sandbox', confirmationId: 'ABCDEF' })).error).toMatch(/no es de este script/);
  });
});

describe('archivo pendiente', () => {
  const state = { confirmationId: 'ABCDEF', targetPcc: 'ZZ9Z', passengers: 1, stage: 'emision-incierta', tickets: [], voided: [] };
  function inTemp(test: (path: string, dir: string) => void) {
    const dir = mkdtempSync(`${tmpdir()}/validate-tickets-`);
    try {
      test(`${dir}/pnr.json`, dir);
    } finally {
      rmSync(dir, { recursive: true });
    }
  }

  it('se reserva antes de Create, una sola vez, y sin localizador manda a revisar CERT', () =>
    inTemp((path) => {
      const file = createPendingFile(path, () => {});
      expect(file.exists()).toBe(false);
      file.reserve();
      expect(() => createPendingFile(path, () => {}).reserve()).toThrow(/EEXIST/);
      expect(parsePending(readFileSync(path, 'utf8')).error).toMatch(/TEST\/PASSENGER/);
    }));

  it('guarda algo que parsePending acepta, sin dejar temporales, y se borra', () =>
    inTemp((path, dir) => {
      const file = createPendingFile(path, () => {});
      file.reserve();
      file.save(state);
      expect(parsePending(readFileSync(path, 'utf8'))).toEqual({ ...MARK, ...state });
      expect(readdirSync(dir)).toEqual(['pnr.json']);
      file.clear();
      expect(readdirSync(dir)).toEqual([]);
    }));

  it('al cerrar una emisión incierta conserva el localizador', () =>
    inTemp((path, dir) => {
      const file = createPendingFile(path, () => {});
      file.save(state);
      expect(file.archive({ cerradoSinVer: 1, cerradoEl: '2026-12-17T00:00:00.000Z' })).toBe(`${dir}/pnr-cerrado-ABCDEF.json`);
      expect(readdirSync(dir)).toEqual(['pnr-cerrado-ABCDEF.json']);
      expect(JSON.parse(readFileSync(`${dir}/pnr-cerrado-ABCDEF.json`, 'utf8'))).toMatchObject({ cerradoSinVer: 1, cerradoEl: '2026-12-17T00:00:00.000Z' });
    }));

  it('si no puede guardar, lanza y entrega el contenido completo para guardarlo a mano', () =>
    inTemp((_path, dir) => {
      let reported = '';
      writeFileSync(`${dir}/no-es-carpeta`, '');
      const file = createPendingFile(`${dir}/no-es-carpeta/pnr.json`, (message: string) => {
        reported = message;
      });
      expect(() => file.save(state)).toThrow();
      expect(parsePending(reported.slice(reported.indexOf('{')))).toEqual({ ...MARK, ...state });
      expect(file.state).toEqual(state);
      // Para que el aviso final remita al JSON impreso y no al archivo, que no lo tiene.
      expect(file.saveFailed).toBe(true);
    }));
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

  it('emisión incierta sin boleto visible: ni la corrida ni la limpieza cancelan; cerrarla es aparte', async () => {
    // Sabre sí emitió, pero el boleto no aparece en la reserva.
    const t = setup(
      'tickets',
      { ticketing: { fulfill: [{ uncertain: 'TRANSPORT' }] } },
      editGet((body) => delete body.flightTickets),
    );
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    expect(t.file()).toMatchObject({ confirmationId: 'FAKEAA', targetPcc: 'ZZ9Z', passengers: 1, stage: 'emision-incierta', tickets: [] });

    await expect(t.cleanup(t.file()!)).resolves.toEqual({ ok: false, clean: false });
    expect(t.operations()).toEqual(['createBooking', 'fulfill']);
    expect(t.file()).toMatchObject({ stage: 'emision-incierta' });

    // El cierre no es «todo bien»: deja constancia de cuántos boletos no vio y dónde quedó el archivo.
    await expect(t.cleanup(t.file()!, true)).resolves.toEqual({ ok: false, clean: true, closedUnseen: 1 });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'cancelBooking']);
    expect(t.file()).toBeUndefined();
    expect(t.archived()).toMatchObject({ confirmationId: 'FAKEAA', cerradoSinVer: 1, cerradoEl: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    expect(t.steps.find(({ name }) => name === 'cerrado-sin-ver')?.value).toEqual({ faltan: 1, archivo: 'archivado.json' });
  });

  it('emisión incierta con el boleto que aparece tarde: la limpieza lo anula y cancela', async () => {
    let hidden = true;
    const t = setup(
      'tickets',
      { ticketing: { fulfill: [{ uncertain: 'TRANSPORT' }] } },
      editGet((body) => hidden && delete body.flightTickets),
    );
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    hidden = false;
    await expect(t.cleanup(t.file()!)).resolves.toEqual({ ok: true, clean: true });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'voidTickets', 'cancelBooking']);
    expect(t.archived()).toBeUndefined();
  });

  it.each(['INVALID_TICKET_STOCK', 'COMMISSION_REQUIRED', 'HARDCOPY_PRINTER', 'SECURE_FLIGHT'] as const)(
    '%s: DOWNLINE_SERVICE_ERROR es incierto sin mirar el texto (ADR-031)',
    async (downline) => {
      const t = setup('cancel', { ticketing: { fulfill: [{ downline }] } });
      await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
      expect(t.operations()).toEqual(['createBooking', 'fulfill']);
      expect(t.file()).toMatchObject({ stage: 'emision-incierta' });
    },
  );

  it('BOOKING_FULFILLED es incierto: la reserva ya tiene boletos', async () => {
    const t = setup('tickets', { ticketing: { fulfill: [{ error: 'BOOKING_FULFILLED' }] } });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    expect(t.operations()).toEqual(['createBooking', 'fulfill']);
    expect(t.steps.filter(({ name }) => name.startsWith('verify'))).toHaveLength(6);
  });

  it.each([404, 408, 409, 499])('Fulfill con un %i del gateway es emisión incierta: no cancela', async (status) => {
    // Sabre emitió, pero la respuesta se perdió en el camino y el boleto no aparece en la reserva.
    const t = setup('tickets', {}, (inner) => async (input, init) => {
      const response = await inner(input, init);
      if (String(input).endsWith('fulfillFlightTickets')) return new Response('', { status });
      return editGet((body) => delete body.flightTickets)(async () => response)(input, init);
    });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    expect(t.operations()).toEqual(['createBooking', 'fulfill']);
    expect(t.file()).toMatchObject({ stage: 'emision-incierta' });
  });

  it('un 403 del gateway en Fulfill es rechazo: cancela', async () => {
    const t = setup(
      'tickets',
      {},
      (inner) => async (input, init) => (String(input).endsWith('fulfillFlightTickets') ? new Response('', { status: 403 }) : inner(input, init)),
    );
    await expect(t.run()).resolves.toEqual({ ok: false, clean: true });
    expect(t.operations()).toEqual(['createBooking', 'cancelBooking']);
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

  it('un boleto anulado que no está en la reserva no atasca la limpieza', async () => {
    let cancels = 0;
    const t = setup('tickets', { ticketing: { fulfill: [{ uncertain: 'NOT_COMMITTED' }] } }, (inner) => async (input, init) => {
      if (String(input).endsWith('cancelBooking') && (cancels += 1) === 1) return new Response('{}', { status: 503 });
      return inner(input, init);
    });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    expect(t.file()).toMatchObject({ tickets: ['9990000000001'], voided: ['9990000000001'] });
    await expect(t.cleanup(t.file()!)).resolves.toEqual({ ok: true, clean: true });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'voidTickets', 'cancelBooking']);
  });

  it('un voidedTickets con guion se guarda como número de 13 caracteres', async () => {
    let cancels = 0;
    const t = setup('tickets', { ticketing: { fulfill: [{ uncertain: 'NOT_COMMITTED' }] } }, (inner) => async (input, init) => {
      const url = String(input);
      if (url.endsWith('cancelBooking') && (cancels += 1) === 1) return new Response('{}', { status: 503 });
      const response = await inner(input, init);
      if (!url.endsWith('voidFlightTickets')) return response;
      const body = await response.json();
      body.voidedTickets = body.voidedTickets.map((number: string) => `${number.slice(0, 3)}-${number.slice(3)}`);
      return Response.json(body);
    });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    expect(t.file()).toMatchObject({ voided: ['9990000000001'] });
    expect(parsePending(JSON.stringify({ ...MARK, ...t.file() })).error).toBeUndefined();
  });

  it('el número con sufijo /NN se guarda sin él, y la limpieza lo acepta', async () => {
    const t = setup('tickets', {}, (inner) => async (input, init) => {
      const response = await inner(input, init);
      if (!String(input).endsWith('fulfillFlightTickets')) return response;
      const body = await response.json();
      for (const ticket of body.tickets) ticket.number += '/01';
      return Response.json(body);
    });
    await expect(t.run()).resolves.toEqual({ ok: true, clean: true });
    for (const state of t.saved) expect(parsePending(JSON.stringify({ ...MARK, ...state })).error).toBeUndefined();
  });

  it.each([
    ['errors', { category: 'APPLICATION_ERROR', type: 'DOWNLINE_SERVICE_FAILURE', description: 'x' }],
    ['un aviso', { category: 'WARNING', type: 'DOWNLINE_SERVICE_FAILURE', description: 'x' }],
  ])('un Get parcial, sin flights y con %s, no vale como reserva cancelada', async (_, item) => {
    const t = setup(
      'tickets',
      {},
      editGet((body) => {
        delete body.flights;
        body.errors = [item];
      }),
    );
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    expect(t.file()).toMatchObject({ confirmationId: 'FAKEAA' });
    expect(JSON.stringify(t.steps.find(({ name }) => name.startsWith('get-void'))?.value)).toContain('DOWNLINE_SERVICE_FAILURE');
  });

  it('cancela aunque el Get no traiga flights, y RESOURCE_UNAVAILABLE no estorba', async () => {
    const t = setup(
      'tickets',
      {},
      editGet((body) => {
        delete body.flights;
        body.errors = [{ category: 'WARNING', type: 'RESOURCE_UNAVAILABLE', description: 'fare rules' }];
      }),
    );
    await expect(t.run()).resolves.toEqual({ ok: true, clean: true });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'voidTickets', 'cancelBooking']);
  });

  const createFails =
    (type: string, category = 'APPLICATION_ERROR') =>
    (inner: typeof fetch): typeof fetch =>
    async (input, init) =>
      String(input).endsWith('createBooking') ? Response.json({ errors: [{ category, type, description: 'x' }] }) : inner(input, init);

  it.each(['INTERNAL_SERVER_TIMEOUT', 'DOWNLINE_SERVICE_ERROR', 'DOWNLINE_SERVICE_FAILURE', 'UNABLE_TO_END_TRANSACTION'])(
    'Create con %s avisa que pudo quedar una reserva',
    async (type) => {
      const t = setup('tickets', {}, createFails(type));
      await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
      expect(t.steps.at(-1)).toMatchObject({ name: 'aviso' });
    },
  );

  it('Create con un rechazo de validación, o un 400, no deja nada', async () => {
    const t = setup('tickets', {}, createFails('INVALID_VALUE', 'BAD_REQUEST'));
    await expect(t.run()).resolves.toEqual({ ok: false, clean: true });
    const other = setup(
      'tickets',
      {},
      (inner) => async (input, init) => (String(input).endsWith('createBooking') ? new Response('{}', { status: 400 }) : inner(input, init)),
    );
    await expect(other.run()).resolves.toEqual({ ok: false, clean: true });
  });

  it('si no se puede guardar el PNR recién creado, no emite', async () => {
    const t = setup('tickets');
    t.pending.save = () => {
      throw new Error('ENOSPC');
    };
    await expect(t.run()).rejects.toThrow('ENOSPC');
    expect(t.operations()).toEqual(['createBooking']);
  });

  describe('vuelo que no opera ese día', () => {
    const SCHEDULE = 'UNABLE_TO_BOOK_FLIGHTS_CHECK_SCHEDULE';
    /** Create rechaza con SCHEDULE las primeras `times` veces; luego va al fake. */
    const scheduleFails = (times: number, type = SCHEDULE) => {
      let failed = 0;
      return (inner: typeof fetch): typeof fetch =>
        async (input, init) => {
          if (String(input).endsWith('createBooking') && failed < times) {
            failed += 1;
            return Response.json({ errors: [{ category: 'BAD_REQUEST', type, description: 'The flight does not operate on the given departure date' }] });
          }
          return inner(input, init);
        };
    };
    const retries = () => {
      const asked: number[] = [];
      const nextCreateRequest = async () => {
        asked.push(asked.length + 2);
        return buildCreateRequest(resolvePlan(env) as any, { flights: [{ flightNumber: 1000 + asked.length, airlineCode: 'DL' }] });
      };
      return { asked, nextCreateRequest };
    };
    const creates = (t: ReturnType<typeof setup>) => t.exchanges.filter((e) => e.operation === 'createBooking');

    // WRONG_STATUS_CODE: en CERT, DL439 se vendió en NN (sin confirmar) y Create no devolvió reserva.
    it.each([SCHEDULE, 'UNABLE_TO_BOOK_FLIGHTS_WRONG_STATUS_CODE'])('con %s prueba la siguiente opción de BFM y sigue con la que reserva', async (type) => {
      const t = setup('cancel', {}, scheduleFails(2, type));
      const { asked, nextCreateRequest } = retries();
      await expect(t.run({ nextCreateRequest })).resolves.toEqual({ ok: true, clean: true });
      expect(asked).toEqual([2, 3]);
      expect(creates(t).map((e) => e.request.flightDetails.flights[0].flightNumber)).toEqual([948, 1001, 1002]);
      expect(t.steps.filter(({ name }) => name.startsWith('create')).map(({ name, value }) => [name, value.ok])).toEqual([
        ['create', false],
        ['create-2', false],
        ['create-3', true],
      ]);
      expect(t.operations()).toEqual(['createBooking', 'fulfill', 'cancelBooking']);
      expect(t.file()).toBeUndefined();
    });

    it(`con ${MAX_CREATE_ATTEMPTS} rechazos se detiene sin dejar nada`, async () => {
      const t = setup('cancel', {}, scheduleFails(9));
      const { asked, nextCreateRequest } = retries();
      await expect(t.run({ nextCreateRequest })).resolves.toEqual({ ok: false, clean: true });
      expect(creates(t)).toHaveLength(MAX_CREATE_ATTEMPTS);
      expect(asked).toEqual([2, 3]);
      expect(t.operations()).toEqual([]);
      expect(t.file()).toBeUndefined();
    });

    it('sin más opciones, o si Revalidate falla, se detiene sin dejar nada', async () => {
      const none = setup('cancel', {}, scheduleFails(9));
      await expect(none.run({ nextCreateRequest: async () => undefined })).resolves.toEqual({ ok: false, clean: true });
      expect(creates(none)).toHaveLength(1);
      expect(none.steps.at(-1)).toMatchObject({ name: 'sin-opciones' });
      const broken = setup('cancel', {}, scheduleFails(9));
      const failing = async () => {
        throw new Error('Revalidate no devolvió el itinerario');
      };
      await expect(broken.run({ nextCreateRequest: failing })).resolves.toEqual({ ok: false, clean: true });
      expect(creates(broken)).toHaveLength(1);
      expect(broken.steps.at(-1)).toMatchObject({ name: 'error', value: { message: 'Revalidate no devolvió el itinerario' } });
    });

    it('cualquier otro error de Create sigue como antes: no reintenta', async () => {
      const t = setup('cancel', {}, createFails('INVALID_VALUE', 'BAD_REQUEST'));
      const { asked, nextCreateRequest } = retries();
      await expect(t.run({ nextCreateRequest })).resolves.toEqual({ ok: false, clean: true });
      expect(asked).toEqual([]);
      const halfway = setup('cancel', {}, createFails('INTERNAL_SERVER_TIMEOUT'));
      await expect(halfway.run(retries())).resolves.toEqual({ ok: false, clean: false });
      expect(creates(halfway)).toHaveLength(1);
    });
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

describe('opciones de BFM', () => {
  const schedule = (marketing: string) => ({ carrier: { marketing, marketingFlightNumber: 1 } });
  const itinerary = (id: number, ...carriers: string[]) => ({ id, legs: [{ schedules: carriers.map(schedule) }] });
  const found = {
    itineraryGroups: [{ itineraries: [itinerary(1, 'AA'), itinerary(2, 'DL')] }, { itineraries: [itinerary(3, 'DL', 'AA'), itinerary(4, 'DL', 'DL')] }],
  };
  const ids = (options: Array<{ itinerary: { id: number } }>) => options.map((option) => option.itinerary.id);

  it('sin aerolínea, todas en el orden de BFM, con su grupo', () => {
    const options = pickOptions(found as any);
    expect(ids(options)).toEqual([1, 2, 3, 4]);
    expect(options[2]!.group).toBe(found.itineraryGroups[1]);
  });

  it('con aerolínea, solo las que vende ella en todos los vuelos', () => {
    expect(ids(pickOptions(found as any, 'DL'))).toEqual([2, 4]);
    expect(pickOptions(found as any, 'UA')).toEqual([]);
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
        return Response.json({
          ...(voidsFirst ? { voidedTickets: [one] } : {}),
          errors: [{ category: 'CANCELLATION_ERROR', type: 'UNABLE_TO_VOID_TICKET', description: 'Unable to void ticket.' }],
        });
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

  it('emisión incierta con 1 de 2 boletos: anula el conocido, no cancela y espera al otro', async () => {
    const t = setup('partial', { ticketing: { fulfill: [{ uncertain: 'TRANSPORT' }] } });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'voidTickets']);
    expect(t.file()).toMatchObject({ passengers: 2, stage: 'emision-incierta', tickets: ['9990000000001'], voided: ['9990000000001'] });
    expect(t.steps.filter(({ name }) => name.startsWith('verify ('))).toHaveLength(6);

    await expect(t.cleanup(t.file()!)).resolves.toEqual({ ok: false, clean: false });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'voidTickets']);
  });

  it.each(['issued', 'partial'] as const)('Fulfill %s con 1 de 2 boletos: espera, anula el conocido, no cancela', async (outcome) => {
    const t = setup('partial', { ticketing: { fulfill: [outcome] } });
    await expect(t.run()).resolves.toEqual({ ok: false, clean: false });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'voidTickets']);
    expect(t.steps.filter(({ name }) => name.startsWith('verify ('))).toHaveLength(6);
    expect(t.steps.find(({ name }) => name === 'q158')?.value.omitido).toMatch(/hay 1/);
    expect(t.file()).toMatchObject({ passengers: 2, tickets: ['9990000000001'], voided: ['9990000000001'] });

    await expect(t.cleanup(t.file()!)).resolves.toEqual({ ok: false, clean: false });
    expect(t.operations()).toEqual(['createBooking', 'fulfill', 'voidTickets']);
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

  it('tapa el DK aunque Sabre lo repita en un texto libre', () => {
    const steps = [{ step: 'error', value: { message: 'Customer 7712345 not found at ZZ9Z' } }];
    const { text, leaks } = scrubFixture({ steps }, { anonymizer: createAnonymizer({ secrets: ['ZZ9Z', '7712345'] }) });
    expect(leaks).toEqual([]);
    expect(text).not.toMatch(/7712345|ZZ9Z/);
  });

  it('la consola no muestra boletos completos, ni el localizador, ni el PCC, ni el DK', () => {
    const anonymizer = createAnonymizer({ secrets: ['ZZ9Z', '7712345'] });
    expect(maskForConsole({ number: '0061234567890', id: 'QWERTY' }, { anonymizer, confirmationId: 'QWERTY' })).toBe('{"number":"…7890","id":"<PNR>"}');
    expect(maskForConsole('Customer 7712345 not found at ZZ9Z', { anonymizer, confirmationId: undefined })).toBe('Customer XXXX not found at XXXX');
  });
});

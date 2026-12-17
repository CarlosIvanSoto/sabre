// Lógica de scripts/validate-tickets.mjs (#260) que se puede probar sin Sabre: los candados, el
// recorrido con la API pública del SDK, la limpieza y la anonimización. No importa el SDK: recibe el
// cliente, y reconoce sus errores por `name`, para que los tests usen src/ y el script dist/.

export const CERT_HOST = 'api.cert.platform.sabre.com';
export const CONFIRM_RUN = 'emitir-y-anular-en-cert';
export const CONFIRM_CLEANUP = 'limpiar-en-cert';
const RECEIVED_FROM = 'SABRE CLIENT TICKETS';
/** El SDK no pone timeout. Fulfill tardó 8–9 s en CERT. */
const TIMEOUT_MS = 180_000;
const VERIFY_SECONDS = [0, 2, 5, 10, 20, 40];
const VOID_SECONDS = [0, 2, 5, 10, 20];

/** Cómo se anula en cada corrida. Una reserva y una emisión por corrida. */
const VARIANTS = {
  tickets: { passengers: 1, describe: ['anula el boleto con sabre.tickets.void', 'cancela la reserva con booking.cancel, sin VOID'] },
  cancel: { passengers: 1, describe: ['anula el boleto y cancela la reserva en una llamada: booking.cancel con VOID'] },
  partial: {
    passengers: 2,
    describe: [
      'Q-158: anula solo el boleto 2 con sabre.tickets.void',
      'Q-158: pide anular [boleto 1, boleto 2] con HALT_ON_ERROR; el 2 ya está anulado y debería fallar',
      'lee la reserva y anula el boleto 1 si sigue vigente',
      'cancela la reserva con booking.cancel, sin VOID',
    ],
  },
};

/** El plan de la corrida desde las variables de entorno, o `{ error }`. Sin red. */
export function resolvePlan(env, execArgv = []) {
  if (env.SABRE_ENVIRONMENT && env.SABRE_ENVIRONMENT !== 'sandbox') return { error: `SABRE_ENVIRONMENT=${env.SABRE_ENVIRONMENT}: este script solo corre en CERT (sandbox), nunca en producción` };
  if (execArgv.some((arg) => /\.env\.prod/i.test(arg))) return { error: 'se cargó un archivo .env de producción: este script solo corre en CERT, con --env-file=.env' };

  const step = env.SABRE_TICKETS_STEP || 'run';
  if (step !== 'run' && step !== 'cleanup') return { error: 'SABRE_TICKETS_STEP debe ser run o cleanup' };
  const expected = step === 'run' ? CONFIRM_RUN : CONFIRM_CLEANUP;
  const confirmation = env.SABRE_TICKETS_CONFIRM || undefined;
  if (confirmation !== undefined && confirmation !== expected) return { error: `SABRE_TICKETS_CONFIRM debe ser exactamente ${expected} con SABRE_TICKETS_STEP=${step}` };
  const confirmed = confirmation === expected;
  if (step === 'cleanup') return { step, confirmed };

  const variant = env.SABRE_TICKETS_VOID || 'tickets';
  if (!Object.hasOwn(VARIANTS, variant)) return { error: `SABRE_TICKETS_VOID debe ser ${Object.keys(VARIANTS).join(', ')}` };
  const targetPcc = env.SABRE_TARGET_PCC;
  if (!/^[A-Z0-9]{3,4}$/.test(targetPcc ?? '')) return { error: 'falta SABRE_TARGET_PCC, el PCC IATA que emite: 3 o 4 letras mayúsculas o dígitos' };
  const agencyCustomerNumber = env.SABRE_AGENCY_CUSTOMER_NUMBER;
  if (!/^[A-Z0-9]{6,10}$/.test(agencyCustomerNumber ?? '')) return { error: 'falta SABRE_AGENCY_CUSTOMER_NUMBER, el DK: de 6 a 10 letras mayúsculas o dígitos' };
  const printerProfile = Number(env.SABRE_TICKETS_PRINTER_PROFILE || 1);
  if (!Number.isInteger(printerProfile) || printerProfile < 1 || printerProfile > 99) return { error: 'SABRE_TICKETS_PRINTER_PROFILE debe ser un entero de 1 a 99' };
  const commissionPercentage = env.SABRE_TICKETS_COMMISSION_PERCENT || '0.00';
  if (!/^\d{1,2}\.\d{2}$/.test(commissionPercentage)) return { error: 'SABRE_TICKETS_COMMISSION_PERCENT debe tener la forma 0.00' };
  const origin = env.SABRE_BOOKING_ORIGIN || 'DFW';
  const destination = env.SABRE_BOOKING_DESTINATION || 'LAX';
  if (![origin, destination].every((code) => /^[A-Z]{3}$/.test(code))) return { error: 'SABRE_BOOKING_ORIGIN y SABRE_BOOKING_DESTINATION deben ser códigos de 3 letras mayúsculas' };
  const { passengers } = VARIANTS[variant];
  return { step, confirmed, variant, passengers, targetPcc, agencyCustomerNumber, printerProfile, commissionPercentage, origin, destination };
}

/** Lo que va a hacer la corrida, para leerlo antes de confirmar. */
export function describePlan(plan) {
  if (plan.step === 'cleanup') {
    return [
      'CERT, limpieza del PNR pendiente:',
      '- lee la reserva y anula con sabre.tickets.void los boletos que sigan vigentes',
      '- si no queda ninguno, cancela la reserva sin VOID',
      '- no crea reservas ni emite',
    ];
  }
  return [
    `CERT, corrida «${plan.variant}»:`,
    `- crea 1 reserva ${plan.origin}-${plan.destination} a 30 días, con ${plan.passengers} pasajero(s) sintético(s)`,
    `- emite ${plan.passengers} boleto(s) con sabre.tickets.fulfill, CASH, en un solo intento`,
    '- verifica con sabre.tickets.verify',
    ...VARIANTS[plan.variant].describe.map((line) => `- ${line}`),
  ];
}

/** El contenido de .sabre-sandbox-pnr.json, o `{ error }`. Solo acepta PNR de CERT. */
export function parsePending(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { error: 'el archivo del PNR pendiente no es JSON' };
  }
  if (value?.environment !== 'sandbox') return { error: 'el PNR pendiente no es de CERT (environment: sandbox)' };
  if (!/^[A-Z0-9]{6}$/.test(value.confirmationId ?? '')) return { error: 'el PNR pendiente no tiene un localizador válido' };
  const tickets = value.tickets ?? [];
  if (!Array.isArray(tickets) || !tickets.every((number) => /^[0-9A-Z]{13}$/.test(number))) return { error: 'los boletos del PNR pendiente no son números de 13 caracteres' };
  return { ...value, tickets };
}

/** El request de Create Booking: pasajeros sintéticos con Secure Flight, que la ruta de EE. UU. exige. */
export function buildCreateRequest(plan, flightDetails) {
  const travelers = ['TEST', 'TESTDOS'].slice(0, plan.passengers).map((givenName) => ({
    givenName,
    surname: 'PASSENGER',
    passengerCode: 'ADT',
    birthDate: '1980-01-01',
    emails: ['test@example.com'],
    phones: [{ number: '5550000000', label: 'M' }],
    identityDocuments: [{ documentType: 'SECURE_FLIGHT_PASSENGER_DATA', givenName, surname: 'PASSENGER', birthDate: '1980-01-01', gender: 'MALE' }],
  }));
  return {
    targetPcc: plan.targetPcc,
    flightDetails: { ...flightDetails, flights: flightDetails.flights.map((flight) => ({ ...flight, isMarriageGroup: false })) },
    travelers,
    contactInfo: { emails: ['test@example.com'], phones: ['5550000000'] },
    agency: { ticketingPolicy: 'TODAY', agencyCustomerNumber: plan.agencyCustomerNumber },
  };
}

/**
 * `fetch` que solo deja pasar al host REST de CERT y guarda, en orden, las llamadas de Booking
 * Management. No guarda headers: ahí va el token.
 */
export function createRecordingFetch(fetchImpl) {
  const exchanges = [];
  const recordingFetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.protocol !== 'https:' || url.host !== CERT_HOST) throw new Error(`validate-tickets: ${url.host} no es CERT, no se manda`);
    if (!url.pathname.startsWith('/v1/trip/orders/')) return fetchImpl(input, init);
    const exchange = { operation: url.pathname.split('/').at(-1), request: parseBody(init?.body), ms: 0, response: null };
    exchanges.push(exchange);
    const startedAt = Date.now();
    try {
      const response = await fetchImpl(input, init);
      exchange.response = { status: response.status, body: parseBody(await response.clone().text()) };
      return response;
    } catch (error) {
      exchange.transportError = `${error?.name}: ${error?.message}`;
      throw error;
    } finally {
      exchange.ms = Date.now() - startedAt;
    }
  };
  return { fetch: recordingFetch, exchanges };
}

function parseBody(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text ?? null;
  }
}

/** Lo útil de un error del SDK, sin `raw`. */
export function describeError(error) {
  const list = (items) => (Array.isArray(items) && items.length > 0 ? items.map((item) => item.code) : undefined);
  const { name, message, operation, reason, code, status } = error ?? {};
  return JSON.parse(
    JSON.stringify({
      name,
      operation,
      reason,
      code,
      status,
      tickets: error?.tickets?.map((ticket) => ticket.number),
      requestedTickets: error?.requestedTickets,
      warnings: list(error?.warnings),
      errors: list(error?.errors),
      message,
      cause: error?.cause === undefined ? undefined : `${error.cause?.name}: ${error.cause?.code ?? error.cause?.message}`,
    }),
  );
}

/** Para la consola: los boletos como `…1234` y el localizador tapado. */
export function maskForConsole(value, confirmationId) {
  const text = (typeof value === 'string' ? value : JSON.stringify(value)).replace(/(?<!\d)\d{9}(\d{4})(?!\d)/g, '…$1');
  return confirmationId === undefined ? text : text.split(confirmationId).join('<PNR>');
}

const union = (...lists) => [...new Set(lists.flat())];
const isUncertain = (error) => error?.name === 'SabreUncertainOutcomeError';
const options = () => ({ signal: AbortSignal.timeout(TIMEOUT_MS) });

/**
 * El recorrido. `pending.save(state)` guarda el PNR y sus boletos apenas se conocen y
 * `pending.clear()` lo borra, solo cuando la reserva quedó sin vuelos y sin boletos vigentes.
 * Devuelve `ok` (emitió, anuló y canceló, cada cosa al primer intento) y `clean` (no queda nada en CERT).
 */
export async function runTickets({ sabre, plan, createRequest, pending, step, sleep }) {
  const attempt = createAttempt(step);
  const created = await attempt('create', () => sabre.booking.create(createRequest, options()), (booking) => ({
    warnings: booking.warnings.map((w) => w.code),
    errors: booking.errors.map((e) => e.code),
  }));
  if (created.error !== undefined) {
    // Un rechazo no crea nada. Un corte de red pudo crear la reserva, pero sin boleto y sin saber cuál es.
    const rejected = created.error.name === 'SabreBusinessError' || created.error.name === 'TypeError';
    if (!rejected) step('aviso', 'la reserva pudo quedar creada, sin boleto y sin localizador conocido');
    return { ok: false, clean: rejected };
  }
  const state = { confirmationId: created.value.confirmationId, targetPcc: plan.targetPcc, stage: 'reserva-creada', tickets: [] };
  pending.save(state);
  const flow = createFlow({ sabre, state, pending, step, sleep, attempt });

  // --- emisión: un solo intento ---
  state.stage = 'emision-enviada';
  pending.save(state);
  const fulfilled = await attempt(
    'fulfill',
    () =>
      sabre.tickets.fulfill(
        {
          confirmationId: state.confirmationId,
          targetPcc: plan.targetPcc,
          fulfillments: [{ payment: { primaryFormOfPayment: 1 }, ticketingQualifiers: { commissionPercentage: plan.commissionPercentage } }],
          formsOfPayment: [{ type: 'CASH' }],
          designatePrinters: [{ profileNumber: plan.printerProfile }],
          acceptPriceChanges: false,
          priceQuoteExpirationMethod: 'Quit',
        },
        options(),
      ),
    (result) => ({
      status: result.status,
      tickets: result.tickets.map(({ number, ticketStatusCode, isCommitted }) => ({ number, ticketStatusCode, isCommitted })),
      warnings: result.warnings.map((w) => w.code),
      errors: result.errors.map((e) => e.code),
    }),
  );
  const uncertain = isUncertain(fulfilled.error);
  flow.track((fulfilled.value?.tickets ?? fulfilled.error?.tickets ?? []).map((ticket) => ticket.number));

  // --- verificación: con un rechazo basta una lectura ---
  const rejected = fulfilled.error !== undefined && !uncertain;
  const found = await flow.verify(rejected ? [0] : VERIFY_SECONDS);
  if (state.tickets.length === 0 && uncertain && !saysNothingIssued(fulfilled.error)) {
    state.stage = 'emision-incierta';
    pending.save(state);
    step('detenido', 'emisión incierta y sin boletos visibles: la reserva queda viva, sin cancelar, para no perder un boleto');
    return { ok: false, clean: false };
  }
  if (state.tickets.length > 0) {
    state.stage = 'emitido';
    pending.save(state);
  }

  // --- void ---
  let voidOk = false;
  if (state.tickets.length === 0) step('void', { omitido: 'no hubo boletos' });
  else if (plan.variant === 'cancel') voidOk = await flow.cancel({ withVoid: true });
  else if (plan.variant === 'partial' && state.tickets.length === 2) voidOk = await flow.partialVoid();
  else {
    if (plan.variant === 'partial') step('q158', { omitido: `hacen falta 2 boletos y hay ${state.tickets.length}` });
    voidOk = (await flow.voidTickets('void', state.tickets)) && plan.variant !== 'partial';
  }

  const clean = await flow.settle();
  return { ok: clean && voidOk && found && fulfilled.error === undefined && !flow.usedPlanB(), clean };
}

/** Retoma un PNR pendiente: anula lo que siga vigente y cancela. Nunca emite. */
export async function runCleanup({ sabre, state, pending, step, sleep }) {
  const flow = createFlow({ sabre, state, pending, step, sleep, attempt: createAttempt(step) });
  // Si se cortó alrededor de la emisión, el boleto puede tardar en aparecer en la reserva.
  if (state.stage === 'emision-enviada' || state.stage === 'emision-incierta') await flow.verify(VERIFY_SECONDS);
  const clean = await flow.settle({ wait: [0] });
  return { ok: clean, clean };
}

/** Sabre dice que no emitió, dentro del texto de un `DOWNLINE_SERVICE_ERROR` (CERT, 2026-11-12). */
function saysNothingIssued(error) {
  return error.reason === 'DOWNLINE_SERVICE_ERROR' && /no new tickets have been issued|invalid ticket stock/i.test(`${error.message} ${error.cause?.message ?? ''}`);
}

/** Corre una llamada, anota su resultado con `step` y devuelve `{ value }` o `{ error }`. */
function createAttempt(step) {
  return async (name, call, view) => {
    const startedAt = Date.now();
    try {
      const value = await call();
      step(name, { ok: true, ms: Date.now() - startedAt, ...view(value) });
      return { value };
    } catch (error) {
      step(name, { ok: false, ms: Date.now() - startedAt, error: describeError(error) });
      return { error };
    }
  };
}

function createFlow({ sabre, state, pending, step, sleep, attempt }) {
  const target = { confirmationId: state.confirmationId, ...(state.targetPcc === undefined ? {} : { targetPcc: state.targetPcc }) };
  const voided = new Set();
  let planB = false;

  const track = (numbers) => {
    state.tickets = union(state.tickets, numbers);
    pending.save(state);
  };

  /** Lee la reserva. Un boleto sin `TV` cuenta como pendiente; uno que no está en la reserva, si Sabre no confirmó su void. */
  const read = async (name) => {
    const { value: booking } = await attempt(name, () => sabre.booking.get(target, options()), (b) => ({
      flights: (b.flights ?? []).length,
      isTicketed: b.isTicketed ?? null,
      tickets: (b.flightTickets ?? []).map((t) => ({ number: t.number, code: t.ticketStatusCode ?? null, name: t.ticketStatusName ?? null })),
    }));
    if (booking === undefined) return undefined;
    const codes = new Map((booking.flightTickets ?? []).map((t) => [t.number, t.ticketStatusCode]));
    track([...codes.keys()]);
    const live = state.tickets.filter((number) => (codes.has(number) ? codes.get(number) !== 'TV' : !voided.has(number)));
    return { flights: (booking.flights ?? []).length, live };
  };

  /** Lee hasta que `done(lectura)` o se acabe la espera. Devuelve la última lectura que salió bien. */
  const poll = async (name, seconds, done) => {
    let last;
    let elapsed = 0;
    for (const second of seconds) {
      if (second > elapsed) await sleep((second - elapsed) * 1000);
      elapsed = second;
      last = (await read(`${name} (${second} s)`)) ?? last;
      if (last !== undefined && done(last)) break;
    }
    return last;
  };

  /** `sabre.tickets.verify` hasta ver todos los boletos esperados. */
  const verify = async (seconds) => {
    let elapsed = 0;
    for (const second of seconds) {
      if (second > elapsed) await sleep((second - elapsed) * 1000);
      elapsed = second;
      const expectedTickets = state.tickets;
      const { value } = await attempt(`verify (${second} s)`, () => sabre.tickets.verify({ ...target, expectedTickets }, options()), (r) => ({
        status: r.status,
        tickets: r.tickets?.map((t) => ({ number: t.number, code: t.ticketStatusCode })),
        missing: r.missing,
      }));
      track((value?.tickets ?? []).map((t) => t.number));
      if (value?.status === 'issued') return true;
    }
    return false;
  };

  /** Un `sabre.tickets.void`, sin reintento. */
  const voidTickets = async (name, tickets, extra = {}) => {
    const { value, error } = await attempt(
      name,
      () => sabre.tickets.void({ tickets, ...(state.targetPcc === undefined ? {} : { targetPcc: state.targetPcc }), receivedFrom: RECEIVED_FROM, ...extra }, options()),
      (r) => ({ status: r.status, voidedTickets: r.voidedTickets, warnings: r.warnings.map((w) => w.code) }),
    );
    const done = value?.voidedTickets ?? (isUncertain(error) ? error.tickets.map((t) => t.number) : []);
    for (const number of done) voided.add(number);
    return value?.status === 'voided';
  };

  const cancel = async ({ withVoid }) => {
    const { value } = await attempt(
      withVoid ? 'cancel-void' : 'cancel',
      () => sabre.booking.cancel({ ...target, cancelAll: true, ...(withVoid ? { flightTicketOperation: 'VOID' } : {}), retrieveBooking: true }, options()),
      (r) => ({ voidedTickets: r.voidedTickets, warnings: r.warnings.map((w) => w.code) }),
    );
    for (const number of value?.voidedTickets ?? []) voided.add(number);
    return value !== undefined;
  };

  /**
   * Q-158. El boleto 2 se anula solo y luego se pide [1, 2] con `HALT_ON_ERROR`: si Sabre procesa en
   * orden, anula el 1 y falla en el 2. Se lee si llegó `voidedTickets` y cómo quedó el 1. Que el
   * segundo void falle es lo esperado: lo que siga vigente lo anula `settle`.
   */
  const partialVoid = async () => {
    const [one, two] = state.tickets;
    if (!(await voidTickets('void-boleto-2', [two]))) return false;
    const before = await poll('get-boleto-2', VOID_SECONDS, ({ live }) => !live.includes(two));
    if (before === undefined || before.live.includes(two)) {
      step('q158', { omitido: 'el boleto 2 no aparece anulado' });
      return false;
    }
    await voidTickets('q158-void-1-y-2', [one, two], { errorHandlingPolicy: 'HALT_ON_ERROR' });
    const after = await poll('q158-get', VOID_SECONDS, ({ live }) => live.length === 0);
    step('q158', { reportadoComoAnulado: voided.has(one), anuladoEnLaReserva: after === undefined ? null : !after.live.includes(one) });
    if (after?.live.includes(one)) await voidTickets('void-boleto-1', [one]);
    return true;
  };

  /**
   * Deja la reserva limpia o la deja viva. Lee hasta ver los boletos anulados; si alguno sigue vigente,
   * un solo `tickets.void` más. Solo cancela si no queda ninguno, para no perder un boleto sin anular.
   */
  const settle = async ({ wait = VOID_SECONDS } = {}) => {
    let seen = await poll('get-void', wait, ({ live }) => live.length === 0);
    if (seen !== undefined && seen.live.length > 0) {
      planB = true;
      await voidTickets('void-plan-b', seen.live);
      seen = await poll('get-plan-b', VOID_SECONDS, ({ live }) => live.length === 0);
    }
    if (seen === undefined || seen.live.length > 0) {
      step('detenido', seen === undefined ? 'no se pudo leer la reserva: queda viva, sin cancelar' : `${seen.live.length} boleto(s) sin anular: la reserva queda viva, sin cancelar`);
      return false;
    }
    if (state.tickets.length > 0) {
      state.stage = 'anulado';
      pending.save(state);
      // Un boleto anulado no cuenta para verify: se espera `notFound`.
      await attempt('verify-despues-del-void', () => sabre.tickets.verify(target, options()), (r) => ({ status: r.status }));
    }
    if (seen.flights > 0) {
      await cancel({ withVoid: false });
      seen = await poll('get-final', [0, 2, 5], ({ flights }) => flights === 0);
    }
    if (seen === undefined || seen.flights > 0 || seen.live.length > 0) {
      step('detenido', 'la reserva no quedó cancelada');
      return false;
    }
    pending.clear();
    return true;
  };

  return { track, verify, voidTickets, cancel, partialVoid, settle, usedPlanB: () => planB };
}

const PERSONAL = new Map([
  ['givenname', 'TEST'],
  ['middlename', 'TEST'],
  ['surname', 'PASSENGER'],
  ['travelergivenname', 'TEST'],
  ['travelersurname', 'PASSENGER'],
  ['birthdate', '1980-01-01'],
  ['email', 'test@example.com'],
  ['emails', 'test@example.com'],
  ['phone', '5550000000'],
  ['phones', '5550000000'],
  ['documentnumber', 'X0000000'],
  ['street', 'TEST STREET'],
  ['postalcode', '00000'],
  ['bookingsignature', 'XXXX'],
  ['agencyiatanumber', '00000000'],
  ['agencycustomernumber', 'XXXX'],
  ['creationusersine', 'AAA'],
  ['userworkpcc', 'XXXX'],
  ['userhomepcc', 'XXXX'],
  ['ticketingpcc', 'XXXX'],
  ['targetpcc', 'XXXX'],
]);
const LOCATOR_KEYS = new Set(['confirmationid', 'bookingid']);
const TICKET = /(?<!\d)\d{13}(?!\d)/g;

function eachString(value, visit, key = '') {
  if (typeof value === 'string') visit(value, key);
  else if (Array.isArray(value)) for (const item of value) eachString(item, visit, key);
  else if (value !== null && typeof value === 'object') for (const [k, v] of Object.entries(value)) eachString(v, visit, k);
}

/**
 * La fixture como texto JSON y lo que haya quedado sin tapar. Datos personales por llave;
 * localizadores (el nuestro y el de la aerolínea) con un alias; secretos a `XXXX`; boletos a
 * `<aerolínea>` + consecutivo, también sin el prefijo, como en la línea contable.
 * `anonymizer` es `createAnonymizer({ secrets })` de `sabre-client/testing`.
 * @param {unknown} content
 * @param {{ anonymizer: { aliasOf(locator: string): string; anonymize(text: string): string; leaks(text: string): string[] }; tickets?: string[] }} options
 */
export function scrubFixture(content, { anonymizer, tickets = [] }) {
  const aliases = new Map();
  const addTicket = (number) => {
    if (!aliases.has(number)) aliases.set(number, `${number.slice(0, 3)}${String(aliases.size + 1).padStart(10, '0')}`);
  };
  for (const number of tickets) addTicket(number);
  eachString(content, (text, key) => {
    if (LOCATOR_KEYS.has(key.toLowerCase()) && /^[A-Z0-9]{6}$/.test(text)) anonymizer.aliasOf(text);
    for (const [number] of text.matchAll(TICKET)) addTicket(number);
  });
  // Primero los boletos: un secreto numérico dentro de uno lo partiría y quedaría a medias.
  const scrubText = (text) => {
    let result = text;
    for (const [number, alias] of aliases) result = result.split(number).join(alias).split(number.slice(3)).join(alias.slice(3));
    return anonymizer.anonymize(result);
  };
  const scrub = (value, key = '', inPhones = false) => {
    const lower = key.toLowerCase();
    if (typeof value === 'string') {
      if (PERSONAL.has(lower)) return PERSONAL.get(lower);
      return lower === 'number' && inPhones ? '5550000000' : scrubText(value);
    }
    if (Array.isArray(value)) return value.map((item) => scrub(item, key, inPhones));
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, k, inPhones || lower === 'phones' || lower === 'phone')]));
  };
  const text = `${JSON.stringify(scrub(content), null, 2)}\n`;
  const leaks = [...anonymizer.leaks(text), ...([...aliases].some(([number, alias]) => number !== alias && text.includes(number.slice(3))) ? ['boleto'] : [])];
  return { text, leaks };
}

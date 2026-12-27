// Lógica de scripts/validate-tickets.mjs (#260) que se puede probar sin Sabre: los candados, el
// recorrido con la API pública del SDK, la limpieza y la anonimización. No importa el SDK: recibe el
// cliente, y reconoce sus errores por `name`, para que los tests usen src/ y el script dist/.
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';

export const CERT_HOST = 'api.cert.platform.sabre.com';
export const CONFIRM_RUN = 'emitir-y-anular-en-cert';
export const CONFIRM_CLEANUP = 'limpiar-en-cert';
/**
 * Cierra una emisión incierta a la que le faltan boletos. En CERT no hay forma de comprobar que no
 * queden: cerrar asume el riesgo de dejar un boleto sin anular (decisión del usuario).
 */
export const CONFIRM_CLOSE = 'limpiar-sin-boleto-en-cert';
const RECEIVED_FROM = 'SABRE CLIENT TICKETS';
/** El SDK no pone timeout. Fulfill tardó 8–9 s en CERT. */
const TIMEOUT_MS = 180_000;
const VERIFY_SECONDS = [0, 2, 5, 10, 20, 40];
const VOID_SECONDS = [0, 2, 5, 10, 20];
/** Distingue el archivo pendiente de los de otros scripts. */
const PENDING_MARK = { script: 'validate-tickets', environment: 'sandbox' };
const STAGES = ['reserva-creada', 'emision-enviada', 'emision-incierta', 'emitido', 'sin-emitir', 'anulado'];
/** Con estos códigos Create Booking pudo terminar a medias: no prueban que no haya reserva. */
const CREATE_UNCERTAIN = new Set([
  'INTERNAL_SERVER_TIMEOUT',
  'DOWNLINE_SERVICE_ERROR',
  'DOWNLINE_SERVICE_FAILURE',
  'UNABLE_TO_END_TRANSACTION',
  'SYSTEM_SLOW_DOWN',
]);
/**
 * En CERT, BFM ofrece vuelos que Create Booking no puede vender: que no operan en esa fecha
 * (CHECK_SCHEDULE) o que quedan en NN, sin confirmar (WRONG_STATUS_CODE). Son rechazos, no crean
 * nada: se prueba la siguiente opción de BFM, hasta MAX_CREATE_ATTEMPTS Create en total.
 */
const SCHEDULE_REJECTED = new Set(['UNABLE_TO_BOOK_FLIGHTS_CHECK_SCHEDULE', 'UNABLE_TO_BOOK_FLIGHTS_WRONG_STATUS_CODE']);
export const MAX_CREATE_ATTEMPTS = 3;
/** El gateway los rechaza antes de llegar al servicio (ADR-031). */
const GATEWAY_REJECTED = new Set([400, 401, 403, 429]);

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
  if (env.SABRE_ENVIRONMENT && env.SABRE_ENVIRONMENT !== 'sandbox')
    return { error: `SABRE_ENVIRONMENT=${env.SABRE_ENVIRONMENT}: este script solo corre en CERT (sandbox), nunca en producción` };
  if (execArgv.some((arg) => /\.env\.prod/i.test(arg)))
    return { error: 'se cargó un archivo .env de producción: este script solo corre en CERT, con --env-file=.env' };

  const step = env.SABRE_TICKETS_STEP || 'run';
  if (step !== 'run' && step !== 'cleanup') return { error: 'SABRE_TICKETS_STEP debe ser run o cleanup' };
  const expected = step === 'run' ? [CONFIRM_RUN] : [CONFIRM_CLEANUP, CONFIRM_CLOSE];
  const confirmation = env.SABRE_TICKETS_CONFIRM || undefined;
  const confirmed = expected.includes(confirmation);
  if (confirmation !== undefined && !confirmed)
    return { error: `SABRE_TICKETS_CONFIRM debe ser exactamente ${expected.join(' o ')} con SABRE_TICKETS_STEP=${step}` };
  if (step === 'cleanup') return { step, confirmed, close: confirmation === CONFIRM_CLOSE };

  const variant = env.SABRE_TICKETS_VOID || 'tickets';
  if (!Object.hasOwn(VARIANTS, variant)) return { error: `SABRE_TICKETS_VOID debe ser ${Object.keys(VARIANTS).join(', ')}` };
  const targetPcc = env.SABRE_TARGET_PCC;
  if (!/^[A-Z0-9]{3,4}$/.test(targetPcc ?? '')) return { error: 'falta SABRE_TARGET_PCC, el PCC IATA que emite: 3 o 4 letras mayúsculas o dígitos' };
  const agencyCustomerNumber = env.SABRE_AGENCY_CUSTOMER_NUMBER;
  if (!/^[A-Z0-9]{6,10}$/.test(agencyCustomerNumber ?? ''))
    return { error: 'falta SABRE_AGENCY_CUSTOMER_NUMBER, el DK: de 6 a 10 letras mayúsculas o dígitos' };
  const printerProfile = Number(env.SABRE_TICKETS_PRINTER_PROFILE || 1);
  if (!Number.isInteger(printerProfile) || printerProfile < 1 || printerProfile > 99)
    return { error: 'SABRE_TICKETS_PRINTER_PROFILE debe ser un entero de 1 a 99' };
  const commissionPercentage = env.SABRE_TICKETS_COMMISSION_PERCENT || '0.00';
  if (!/^\d{1,2}\.\d{2}$/.test(commissionPercentage)) return { error: 'SABRE_TICKETS_COMMISSION_PERCENT debe tener la forma 0.00' };
  const origin = env.SABRE_BOOKING_ORIGIN || 'DFW';
  const destination = env.SABRE_BOOKING_DESTINATION || 'LAX';
  if (![origin, destination].every((code) => /^[A-Z]{3}$/.test(code)))
    return { error: 'SABRE_BOOKING_ORIGIN y SABRE_BOOKING_DESTINATION deben ser códigos de 3 letras mayúsculas' };
  const carrier = env.SABRE_BOOKING_CARRIER || undefined;
  if (carrier !== undefined && !/^[A-Z0-9]{2}$/.test(carrier))
    return { error: 'SABRE_BOOKING_CARRIER debe ser un código de aerolínea de 2 caracteres, en mayúsculas' };
  const { passengers } = VARIANTS[variant];
  return { step, confirmed, variant, passengers, targetPcc, agencyCustomerNumber, printerProfile, commissionPercentage, origin, destination, carrier };
}

/** Lo que va a hacer la corrida, para leerlo antes de confirmar. */
export function describePlan(plan) {
  if (plan.step === 'cleanup') {
    return [
      'CERT, limpieza del PNR pendiente:',
      '- lee la reserva y anula con sabre.tickets.void los boletos que sigan vigentes',
      '- si no queda ninguno, cancela la reserva sin VOID',
      plan.close
        ? '- CIERRA aunque falten boletos de una emisión incierta. En CERT no hay forma de comprobar que no queden (un ghost ticket no se ve en el PNR y el DQB de CERT no tiene datos): asume el riesgo de dejar un boleto de CERT sin anular'
        : '- si faltan boletos de una emisión incierta, no cancela: la reserva queda viva',
      '- no crea reservas ni emite',
    ];
  }
  return [
    `CERT, corrida «${plan.variant}»:`,
    `- crea 1 reserva ${plan.origin}-${plan.destination} a 30 días${plan.carrier === undefined ? '' : `, solo vuelos ${plan.carrier}`}, con ${plan.passengers} pasajero(s) sintético(s)`,
    `- si Create no puede vender el vuelo (no opera ese día o queda sin confirmar), prueba la siguiente opción de BFM: hasta ${MAX_CREATE_ATTEMPTS} intentos de Create`,
    `- emite ${plan.passengers} boleto(s) con sabre.tickets.fulfill, CASH, en un solo intento`,
    '- verifica con sabre.tickets.verify',
    ...VARIANTS[plan.variant].describe.map((line) => `- ${line}`),
  ];
}

/** El contenido del archivo pendiente, o `{ error }`. Solo acepta el de este script, en CERT y completo. */
export function parsePending(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { error: 'el archivo del PNR pendiente no es JSON' };
  }
  const { script, environment, confirmationId, passengers, stage, tickets, voided = [] } = value ?? {};
  if (script !== PENDING_MARK.script) return { error: 'el PNR pendiente no es de este script (script: validate-tickets)' };
  if (environment !== PENDING_MARK.environment) return { error: 'el PNR pendiente no es de CERT (environment: sandbox)' };
  if (confirmationId === undefined)
    return { error: 'no se conoce el localizador: Create Booking se cortó. Busca en CERT una reserva TEST/PASSENGER, cancélala y borra el archivo' };
  if (!/^[A-Z0-9]{6}$/.test(confirmationId)) return { error: 'el PNR pendiente no tiene un localizador válido' };
  if (!STAGES.includes(stage) || !Number.isInteger(passengers) || passengers < 1)
    return { error: 'el PNR pendiente no tiene una etapa y un número de pasajeros válidos' };
  if (![tickets, voided].every((list) => Array.isArray(list) && list.every((number) => /^[0-9A-Z]{13}$/.test(number))))
    return { error: 'los boletos del PNR pendiente no son números de 13 caracteres' };
  return { ...value, voided };
}

/**
 * Cuántos boletos faltan por ver desde que se mandó la emisión: uno por pasajero, también si Fulfill
 * respondió bien con menos (el SDK no lo detecta, ADR-031). Con 0 no hay nada que esperar.
 */
export function missingTickets({ stage, passengers, tickets }) {
  return stage === 'reserva-creada' || stage === 'sin-emitir' ? 0 : Math.max(0, passengers - tickets.length);
}

/**
 * El archivo del PNR pendiente. `state` es lo último que se quiso guardar; si guardar falla,
 * `report` recibe el contenido completo, porque sin él se pierde el localizador.
 */
export function createPendingFile(path, report) {
  const textOf = (state) => `${JSON.stringify({ ...PENDING_MARK, ...state }, null, 2)}\n`;
  return {
    state: undefined,
    saveFailed: false,
    exists: () => existsSync(path),
    /** Justo antes de Create. Lanza si el archivo ya existe: así dos corridas no se pisan. */
    reserve: () => writeFileSync(path, textOf({ stage: 'create-enviado' }), { flag: 'wx', mode: 0o600 }),
    /** A un temporal y luego `rename`: un corte a la mitad no deja un JSON truncado. */
    save(state) {
      this.state = state;
      try {
        writeFileSync(`${path}.tmp`, textOf(state), { mode: 0o600 });
        renameSync(`${path}.tmp`, path);
      } catch (error) {
        this.saveFailed = true;
        report(`no se pudo guardar ${path}. Cópialo ahí a mano para poder limpiar:\n${textOf(state)}`);
        throw error;
      }
    },
    clear: () => rmSync(path, { force: true }),
    /** Al cerrar sin haber visto todos los boletos: el localizador queda guardado, con `extra`. Devuelve la ruta. */
    archive(extra) {
      this.save({ ...this.state, ...extra });
      const to = path.replace(/\.json$/, `-cerrado-${this.state.confirmationId}.json`);
      renameSync(path, to);
      return to;
    },
  };
}

/**
 * Las opciones de BFM en su orden, cada una con su grupo (Revalidate y Create lo necesitan). Con
 * `carrier`, solo las que esa aerolínea vende (marketing) en todos los vuelos.
 */
export function pickOptions(found, carrier) {
  const options = found.itineraryGroups.flatMap((group) => group.itineraries.map((itinerary) => ({ group, itinerary })));
  if (carrier === undefined) return options;
  return options.filter(({ itinerary }) => itinerary.legs.every((leg) => leg.schedules.every((schedule) => schedule.carrier.marketing === carrier)));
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

/** Para la consola: los boletos como `…1234`, el localizador tapado y los secretos del anonimizador. */
export function maskForConsole(value, { anonymizer, confirmationId }) {
  const text = (typeof value === 'string' ? value : JSON.stringify(value)).replace(/(?<!\d)\d{9}(\d{4})(?!\d)/g, '…$1');
  return anonymizer.anonymize(confirmationId === undefined ? text : text.split(confirmationId).join('<PNR>'));
}

const union = (...lists) => [...new Set(lists.flat())];
const isUncertain = (error) => error?.name === 'SabreUncertainOutcomeError';
const gatewayRejected = (error) => error.name === 'SabreGatewayError' && GATEWAY_REJECTED.has(error.status);
/** El número de 13 caracteres, con la regla de `documentNumber` del SDK: sin `/` ni `-` (y sin el `/NN` del void). */
const plainNumber = (number) => number.replace(/[/-]/g, '').slice(0, 13);
const codesOf = (items) => (items ?? []).map((item) => item.code);
const options = () => ({ signal: AbortSignal.timeout(TIMEOUT_MS) });

/**
 * El recorrido. `pending` es `createPendingFile`, ya reservado: guarda el PNR y sus boletos apenas se
 * conocen, y se borra solo cuando la reserva quedó sin vuelos y sin boletos vigentes o por aparecer.
 * Devuelve `ok` (emitió, anuló y canceló, cada cosa al primer intento) y `clean` (no queda nada en CERT).
 */
export async function runTickets({ sabre, plan, createRequest, nextCreateRequest, pending, step, sleep }) {
  const attempt = createAttempt(step);
  // Un rechazo no crea nada. Un corte o un timeout pudo crear la reserva, sin boleto y sin saber cuál es.
  const createRejected = ({ name, code, warnings, status }) =>
    name === 'TypeError' ||
    (name === 'SabreBusinessError' && ![code, ...codesOf(warnings)].some((item) => CREATE_UNCERTAIN.has(item))) ||
    gatewayRejected({ name, status });
  // El archivo sigue en create-enviado entre intentos: cada uno es un Create más.
  const stopClean = () => {
    pending.clear();
    return { ok: false, clean: true };
  };
  let request = createRequest;
  let created;
  for (let tries = 1; ; tries += 1) {
    created = await attempt(
      tries === 1 ? 'create' : `create-${tries}`,
      () => sabre.booking.create(request, options()),
      (booking) => ({
        warnings: codesOf(booking.warnings),
        errors: codesOf(booking.errors),
      }),
    );
    const { error } = created;
    const retry =
      error !== undefined && SCHEDULE_REJECTED.has(error.code) && createRejected(error) && nextCreateRequest !== undefined && tries < MAX_CREATE_ATTEMPTS;
    if (!retry) break;
    try {
      request = await nextCreateRequest();
    } catch (failure) {
      step('error', describeError(failure));
      return stopClean();
    }
    if (request === undefined) {
      step('sin-opciones', 'BFM no tiene otra opción para probar');
      return stopClean();
    }
  }
  if (created.error !== undefined) {
    if (createRejected(created.error)) return stopClean();
    step('aviso', 'la reserva pudo quedar creada, sin boleto y sin localizador conocido');
    return { ok: false, clean: false };
  }
  const state = {
    confirmationId: created.value.confirmationId,
    targetPcc: plan.targetPcc,
    passengers: plan.passengers,
    stage: 'reserva-creada',
    tickets: [],
    voided: [],
  };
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
      warnings: codesOf(result.warnings),
      errors: codesOf(result.errors),
    }),
  );
  // El mismo criterio que en Create: lo que no es un rechazo seguro es incierto. BOOKING_FULFILLED dice
  // que la reserva ya tiene boletos, y un 4xx del gateway fuera de GATEWAY_REJECTED no prueba nada.
  const { error } = fulfilled;
  const rejected =
    error !== undefined &&
    (error.name === 'TypeError' || (error.name === 'SabreBusinessError' && error.code !== 'BOOKING_FULFILLED') || gatewayRejected(error));
  const uncertain = error !== undefined && !rejected;
  state.stage = uncertain ? 'emision-incierta' : rejected ? 'sin-emitir' : 'emitido';
  flow.track((fulfilled.value?.tickets ?? fulfilled.error?.tickets ?? []).map((ticket) => ticket.number));

  // --- verificación: con un rechazo basta una lectura ---
  const found = await flow.verify(rejected ? [0] : VERIFY_SECONDS);

  // --- void: si falta un boleto, los conocidos van por número, porque la reserva no se cancela ---
  let voidOk = false;
  if (state.tickets.length === 0) step('void', { omitido: 'no hubo boletos' });
  else if (plan.variant === 'cancel' && missingTickets(state) === 0) voidOk = await flow.cancel({ withVoid: true });
  else if (plan.variant === 'partial' && state.tickets.length === 2) voidOk = await flow.partialVoid();
  else {
    if (plan.variant === 'partial') step('q158', { omitido: `hacen falta 2 boletos y hay ${state.tickets.length}` });
    voidOk = (await flow.voidTickets('void', state.tickets)) && plan.variant !== 'partial';
  }

  const clean = await flow.settle();
  return { ok: clean && voidOk && found && fulfilled.error === undefined && !flow.usedPlanB(), clean };
}

/**
 * Retoma un PNR pendiente: anula lo que siga vigente y cancela. Nunca emite. Si faltan boletos de una
 * emisión incierta no cancela, salvo con `close` (`CONFIRM_CLOSE`).
 */
export async function runCleanup({ sabre, state, close = false, pending, step, sleep }) {
  const flow = createFlow({ sabre, state, pending, step, sleep, attempt: createAttempt(step) });
  if (missingTickets(state) > 0) await flow.verify(VERIFY_SECONDS);
  const clean = await flow.settle({ wait: [0], close });
  // Cerrar sin ver todos los boletos no es «todo bien»: puede quedar uno sin anular en CERT.
  return state.cerradoSinVer ? { ok: false, clean, closedUnseen: state.cerradoSinVer } : { ok: clean, clean };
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
  let planB = false;
  let cancelled = false;

  const track = (numbers) => {
    state.tickets = union(state.tickets, numbers.map(plainNumber));
    pending.save(state);
  };
  const trackVoided = (numbers) => {
    state.voided = union(state.voided, numbers.map(plainNumber));
    pending.save(state);
  };

  /**
   * Lee la reserva. Un boleto sin `TV` cuenta como pendiente; uno que no está en la reserva, si Sabre
   * no confirmó su void. Con errores o avisos desconocidos pueden faltar secciones (`complete: false`):
   * esa lectura no sirve para dar algo por cerrado.
   */
  const read = async (name) => {
    const { value: booking } = await attempt(
      name,
      () => sabre.booking.get(target, options()),
      (b) => ({
        flights: (b.flights ?? []).length,
        isTicketed: b.isTicketed ?? null,
        tickets: (b.flightTickets ?? []).map((t) => ({ number: t.number, code: t.ticketStatusCode ?? null, name: t.ticketStatusName ?? null })),
        warnings: codesOf(b.warnings),
        errors: codesOf(b.errors),
      }),
    );
    if (booking === undefined) return undefined;
    const codes = new Map((booking.flightTickets ?? []).map((t) => [plainNumber(t.number), t.ticketStatusCode]));
    track([...codes.keys()]);
    const live = state.tickets.filter((number) => (codes.has(number) ? codes.get(number) !== 'TV' : !state.voided.includes(number)));
    const complete = booking.errors.length === 0 && codesOf(booking.warnings).every((code) => code === 'RESOURCE_UNAVAILABLE');
    return { flights: (booking.flights ?? []).length, live, complete };
  };

  /** Lee hasta que una lectura completa cumpla `done` o se acabe la espera. Devuelve la última que salió bien. */
  const poll = async (name, seconds, done) => {
    let last;
    let elapsed = 0;
    for (const second of seconds) {
      if (second > elapsed) await sleep((second - elapsed) * 1000);
      elapsed = second;
      last = (await read(`${name} (${second} s)`)) ?? last;
      if (last?.complete && done(last)) break;
    }
    return last;
  };

  /** `sabre.tickets.verify` hasta ver todos los boletos: los conocidos y, si la emisión fue incierta, uno por pasajero. */
  const verify = async (seconds) => {
    let elapsed = 0;
    for (const second of seconds) {
      if (second > elapsed) await sleep((second - elapsed) * 1000);
      elapsed = second;
      const expectedTickets = state.tickets.filter((number) => !state.voided.includes(number));
      const { value } = await attempt(
        `verify (${second} s)`,
        () => sabre.tickets.verify({ ...target, expectedTickets }, options()),
        (r) => ({
          status: r.status,
          tickets: r.tickets?.map((t) => ({ number: t.number, code: t.ticketStatusCode })),
          missing: r.missing,
        }),
      );
      track((value?.tickets ?? []).map((t) => t.number));
      if (value?.status === 'issued' && missingTickets(state) === 0) return true;
    }
    return false;
  };

  /** Un `sabre.tickets.void`, sin reintento. */
  const voidTickets = async (name, tickets, extra = {}) => {
    const { value, error } = await attempt(
      name,
      () =>
        sabre.tickets.void(
          { tickets, ...(state.targetPcc === undefined ? {} : { targetPcc: state.targetPcc }), receivedFrom: RECEIVED_FROM, ...extra },
          options(),
        ),
      (r) => ({ status: r.status, voidedTickets: r.voidedTickets, warnings: codesOf(r.warnings) }),
    );
    trackVoided(value?.voidedTickets ?? (isUncertain(error) ? error.tickets.map((t) => t.number) : []));
    return value?.status === 'voided';
  };

  const cancel = async ({ withVoid }) => {
    const { value } = await attempt(
      withVoid ? 'cancel-void' : 'cancel',
      () => sabre.booking.cancel({ ...target, cancelAll: true, ...(withVoid ? { flightTicketOperation: 'VOID' } : {}), retrieveBooking: true }, options()),
      (r) => ({ voidedTickets: r.voidedTickets, warnings: codesOf(r.warnings) }),
    );
    trackVoided(value?.voidedTickets ?? []);
    cancelled ||= value !== undefined;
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
    step('q158', { reportadoComoAnulado: state.voided.includes(one), anuladoEnLaReserva: after?.complete ? !after.live.includes(one) : null });
    if (after?.live.includes(one)) await voidTickets('void-boleto-1', [one]);
    return true;
  };

  /**
   * Deja la reserva limpia o la deja viva. Lee hasta ver los boletos anulados; si alguno sigue vigente,
   * un solo `tickets.void` más. Solo cancela si no queda ninguno, ni vigente ni por aparecer (salvo
   * con `close`), para no perder un boleto sin anular.
   */
  const settle = async ({ wait = VOID_SECONDS, close = false } = {}) => {
    const stopped = (reason) => {
      step('detenido', `${reason}: la reserva queda viva, sin cancelar`);
      return false;
    };
    let seen = await poll('get-void', wait, ({ live }) => live.length === 0);
    if (seen !== undefined && seen.live.length > 0) {
      planB = true;
      await voidTickets('void-plan-b', seen.live);
      seen = await poll('get-plan-b', VOID_SECONDS, ({ live }) => live.length === 0);
    }
    if (seen === undefined) return stopped('no se pudo leer la reserva');
    if (seen.live.length > 0) return stopped(`${seen.live.length} boleto(s) sin anular`);
    if (!seen.complete) return stopped('Sabre devolvió la reserva incompleta');
    const missing = missingTickets(state);
    if (missing > 0 && !close) return stopped(`emisión incompleta, falta(n) ${missing} de ${state.passengers} boleto(s) por ver`);

    if (state.tickets.length > 0) {
      // Al cerrar con boletos faltantes la etapa sigue incierta: si algo falla, hay que confirmarlo otra vez.
      if (missing === 0) state.stage = 'anulado';
      pending.save(state);
      // Un boleto anulado no cuenta para verify: se espera `notFound`.
      await attempt(
        'verify-despues-del-void',
        () => sabre.tickets.verify(target, options()),
        (r) => ({ status: r.status }),
      );
    }
    if (!cancelled || seen.flights > 0) {
      await cancel({ withVoid: false });
      seen = await poll('get-final', [0, 2, 5], ({ flights }) => flights === 0);
    }
    if (!seen?.complete || seen.flights > 0 || seen.live.length > 0) {
      step('detenido', 'no se confirmó que la reserva quedara cancelada');
      return false;
    }
    if (missing > 0) {
      state.cerradoSinVer = missing;
      const archivo = pending.archive({ cerradoSinVer: missing, cerradoEl: new Date().toISOString() });
      step('cerrado-sin-ver', { faltan: missing, archivo });
    } else pending.clear();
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

#!/usr/bin/env node
// Prueba `sabre.tickets.fulfill`, `verify` y `void` contra CERT con la API pública del SDK (#260):
// crea una reserva, la emite, la verifica, la anula y la cancela. **Emite boletos reales en CERT.**
// Nunca producción: el entorno está fijo, `fetch` solo deja pasar el host de CERT y el script no
// corre con SABRE_ENVIRONMENT=production ni con un .env.production. Lo corre el usuario, o el agente
// con su permiso para cada corrida; nunca la CI. Necesita `npm run build` antes.
//
// Sin SABRE_TICKETS_CONFIRM imprime lo que haría y sale, sin llamar a Sabre:
//
//   SABRE_TARGET_PCC=<PCC IATA> SABRE_AGENCY_CUSTOMER_NUMBER=<DK> SABRE_TICKETS_VOID=tickets \
//     SABRE_TICKETS_CONFIRM=emitir-y-anular-en-cert node --env-file=.env scripts/validate-tickets.mjs
//
// SABRE_TICKETS_VOID elige cómo se anula. Cada corrida es una reserva y una sola emisión:
//   tickets  1 boleto. `tickets.void` y luego `booking.cancel` sin VOID (por defecto).
//   cancel   1 boleto. `booking.cancel` con VOID.
//   partial  2 boletos, para Q-158: un `tickets.void` de dos boletos en el que falla el segundo.
//
// Otras variables: SABRE_TICKETS_PRINTER_PROFILE (1), SABRE_TICKETS_COMMISSION_PERCENT (0.00),
// SABRE_BOOKING_ORIGIN (DFW) y SABRE_BOOKING_DESTINATION (LAX), más las de lib/env-credentials.mjs.
// SABRE_BOOKING_CARRIER (opcional, p. ej. DL) pide a BFM solo esa aerolínea (VendorPref) y se queda
// con las opciones que ella vende en todos los vuelos.
//
// En CERT, BFM ofrece vuelos que Create no puede vender: no operan ese día
// (UNABLE_TO_BOOK_FLIGHTS_CHECK_SCHEDULE) o quedan en NN (UNABLE_TO_BOOK_FLIGHTS_WRONG_STATUS_CODE).
// Esos rechazos no crean nada: se revalida y reserva la siguiente opción, hasta 3 Create en total. Cada
// intento queda como paso (create, create-2, create-3) y en la fixture. Otro error de Create no se
// reintenta.
// Los requisitos de emisión en CERT están en wiki/concepts/emision-de-boletos.md, S8.
//
// Si se corta: .sabre-sandbox-tickets.json (en .gitignore) se reserva antes de Create y guarda el
// localizador, el PCC, la etapa y los boletos desde que existen. Se borra solo cuando la reserva queda
// sin vuelos y sin boletos vigentes o por aparecer. Mientras exista, el script no crea otra reserva;
// tampoco si hay un .sabre-sandbox-pnr.json, el de los otros scripts. Para limpiar:
//
//   SABRE_TICKETS_STEP=cleanup SABRE_TICKETS_CONFIRM=limpiar-en-cert \
//     node --env-file=.env scripts/validate-tickets.mjs
//
// Un boleto que no se pudo anular deja la reserva viva, sin cancelar. También una emisión incierta en
// la que no aparecen todos los boletos: pueden existir sin verse en la reserva. En CERT no hay forma
// de comprobar que no queden boletos: un ghost ticket no se ve en el PNR y el DQB de CERT no tiene
// datos. Cerrar con la otra confirmación asume el riesgo de dejar un boleto de CERT sin anular;
// cancela y conserva el localizador en .sabre-sandbox-tickets-cerrado-<PNR>.json:
//
//   SABRE_TICKETS_STEP=cleanup SABRE_TICKETS_CONFIRM=limpiar-sin-boleto-en-cert \
//     node --env-file=.env scripts/validate-tickets.mjs
//
// No limpies mientras una corrida sigue en curso: la limpieza no lo comprueba.
//
// Salida: 0 todo bien, 1 algo falló pero no queda nada en CERT, 2 no corrió, 3 hay que limpiar o
// revisar, 4 se cerró sin ver todos los boletos (puede quedar uno sin anular en CERT; el archivo
// -cerrado-<PNR>.json dice cuántos y cuándo).
//
// Fixture: test/fixtures/tickets.sandbox-<corrida>.json, o -incompleto-<fecha y hora UTC> si algo
// falló, para no pisar la de otra corrida. Anonimizada: no se escribe si queda un secreto, un
// localizador o un número de boleto.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildBookingFlightDetails, buildRevalidateItineraryRequest, Sabre } from '../dist/index.js';
import { createAnonymizer } from '../dist/testing.js';
import { fileTokenStore } from './file-token-store.mjs';
import { envCredentials } from './lib/env-credentials.mjs';
import {
  buildCreateRequest,
  CONFIRM_CLEANUP,
  CONFIRM_CLOSE,
  CONFIRM_RUN,
  createPendingFile,
  createRecordingFetch,
  describeError,
  describePlan,
  maskForConsole,
  missingTickets,
  parsePending,
  pickOptions,
  resolvePlan,
  runCleanup,
  runTickets,
  scrubFixture,
} from './lib/validate-tickets.mjs';

const ENVIRONMENT = 'sandbox';
const PENDING_FILE = fileURLToPath(new URL('../.sabre-sandbox-tickets.json', import.meta.url));
/** El de record-w4-cert.mjs y los otros scripts de grabación: no se toca. */
const SHARED_FILE = fileURLToPath(new URL('../.sabre-sandbox-pnr.json', import.meta.url));
const cleanupCommand = (confirmation) => `SABRE_TICKETS_STEP=cleanup SABRE_TICKETS_CONFIRM=${confirmation} node --env-file=.env scripts/validate-tickets.mjs`;

const stop = (message, code = 2) => {
  console.error(message);
  process.exit(code);
};

// --- candados, sin red ---
const plan = resolvePlan(process.env, process.execArgv);
if (plan.error !== undefined) stop(plan.error);
const pending = createPendingFile(PENDING_FILE, (message) => console.error(message));
if (plan.step === 'run') {
  if (pending.exists()) stop(`hay un PNR pendiente en ${PENDING_FILE}. Límpialo antes:\n  ${cleanupCommand(CONFIRM_CLEANUP)}`);
  if (existsSync(SHARED_FILE)) stop(`hay un PNR pendiente de otro script en ${SHARED_FILE}. Límpialo antes con ese script`);
} else {
  if (!pending.exists()) stop('no hay ningún PNR pendiente: nada que limpiar');
  pending.state = parsePending(readFileSync(PENDING_FILE, 'utf8'));
  if (pending.state.error !== undefined) stop(pending.state.error);
}
console.log(describePlan(plan).join('\n'));
if (!plan.confirmed) stop(`no se llamó a Sabre. Para correrlo, agrega SABRE_TICKETS_CONFIRM=${plan.step === 'run' ? CONFIRM_RUN : CONFIRM_CLEANUP}`);

// --- cliente y registro ---
const { credentials, secrets } = envCredentials();
const recorder = createRecordingFetch(fetch);
const sabre = new Sabre({ environment: ENVIRONMENT, credentials, fetch: recorder.fetch, retry: { maxRetries: 0 }, tokenStore: fileTokenStore });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const anonymizer = createAnonymizer({ secrets: [...secrets, plan.targetPcc ?? pending.state?.targetPcc, plan.agencyCustomerNumber] });
const mask = (value) => maskForConsole(value, { anonymizer, confirmationId: pending.state?.confirmationId });
const steps = [];
const step = (name, value) => {
  steps.push({ step: name, value });
  console.log(`${name}: ${mask(value)}`);
};
/** Dice qué quedó en CERT y cómo seguir. `false` si no quedó nada. */
const explainPending = () => {
  if (!pending.exists()) return false;
  const { state } = pending;
  if (state === undefined) {
    console.error(
      `REVISA CERT: Create Booking se cortó y pudo dejar una reserva TEST/PASSENGER sin boleto.\nBúscala a mano, cancélala y borra ${PENDING_FILE}`,
    );
    return true;
  }
  if (pending.saveFailed) {
    console.error(`QUEDA ALGO EN CERT, y ${PENDING_FILE} no tiene el localizador: no se pudo guardar.\nCopia ahí el JSON impreso arriba antes de limpiar.`);
    return true;
  }
  const missing = missingTickets(state);
  console.error(
    [
      `QUEDA ALGO EN CERT (etapa: ${state.stage}, boletos conocidos: ${state.tickets.length} de ${state.passengers}).`,
      `El localizador y los boletos están en ${PENDING_FILE}. No lo borres. Para limpiar:`,
      `  ${cleanupCommand(CONFIRM_CLEANUP)}`,
      ...(missing > 0
        ? [
            `Emisión incompleta: falta(n) ${missing} boleto(s) por ver. Mientras no aparezcan, la limpieza no cancela la reserva.`,
            'En CERT no hay forma de comprobar que no queden boletos: un ghost ticket no se ve en el PNR y el DQB de CERT no tiene datos.',
            'Cerrar asume el riesgo de dejar un boleto de CERT sin anular. Para cerrar así:',
            `  ${cleanupCommand(CONFIRM_CLOSE)}`,
          ]
        : []),
    ].join('\n'),
  );
  return true;
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => {
    console.error(`\ninterrumpido (${signal}): una llamada en curso pudo haberse hecho en Sabre`);
    process.exit(explainPending() ? 3 : 1);
  });
}

// --- antes de Create: si algo falla aquí, no quedó nada en CERT ---
let createRequest;
let nextCreateRequest;
if (plan.step === 'run') {
  try {
    const { search, candidates } = await shop();
    let next = 0;
    nextCreateRequest = async () => (next < candidates.length ? buildCreateRequest(plan, await revalidate(search, candidates[next++])) : undefined);
    createRequest = await nextCreateRequest();
    pending.reserve();
  } catch (error) {
    step('error', describeError(error));
    stop('no se creó ninguna reserva', 1);
  }
}

// --- desde aquí, una excepción no prueba que CERT quedó limpio ---
let result = { ok: false, clean: false };
try {
  result =
    plan.step === 'cleanup'
      ? await runCleanup({ sabre, state: pending.state, close: plan.close, pending, step, sleep })
      : await runTickets({ sabre, plan, createRequest, nextCreateRequest, pending, step, sleep });
} catch (error) {
  step('error', describeError(error));
}
// Primero lo que hay que limpiar: un fallo al escribir la fixture no debe taparlo.
const left = explainPending();
if (plan.step === 'run') {
  try {
    saveFixture();
  } catch (error) {
    console.error(`no se pudo escribir la fixture: ${mask(error.message)}`);
  }
}
if (result.closedUnseen) console.error(`CERRADO SIN VER ${result.closedUnseen} boleto(s): si existen, quedan sin anular en CERT.`);
console.log(`resultado: ${result.ok ? 'todo bien' : 'con fallos, revisa los pasos'}`);
process.exit(left || !result.clean ? 3 : result.closedUnseen ? 4 : result.ok ? 0 : 1);

/** BFM: los itinerarios directos a 30 días, de SABRE_BOOKING_CARRIER si está. Solo lectura. */
async function shop() {
  const departure = `${new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)}T10:00:00`;
  const search = {
    OTA_AirLowFareSearchRQ: {
      Version: '5',
      POS: { Source: [{ PseudoCityCode: plan.targetPcc, RequestorID: { Type: '1', ID: '1', CompanyName: { Code: 'TN' } } }] },
      OriginDestinationInformation: [
        { DepartureDateTime: departure, OriginLocation: { LocationCode: plan.origin }, DestinationLocation: { LocationCode: plan.destination } },
      ],
      TravelPreferences: { MaxStopsQuantity: 0, ...(plan.carrier === undefined ? {} : { VendorPref: [{ Code: plan.carrier }] }) },
      TravelerInfoSummary: { AirTravelerAvail: [{ PassengerTypeQuantity: [{ Code: 'ADT', Quantity: plan.passengers }] }] },
      TPA_Extensions: { IntelliSellTransaction: { RequestType: { Name: '50ITINS' } } },
    },
  };
  const found = await sabre.air.bargainFinderMax(search);
  const candidates = pickOptions(found, plan.carrier);
  step('opciones', { bfm: pickOptions(found).length, ...(plan.carrier === undefined ? {} : { [plan.carrier]: candidates.length }) });
  if (candidates.length === 0) throw new Error(`BFM no devolvió itinerarios${plan.carrier === undefined ? '' : ` de ${plan.carrier}`}`);
  return { search, candidates };
}

/** Revalidate de una opción de BFM: los vuelos para Create. Solo lectura. */
async function revalidate(search, option) {
  const revalidated = await sabre.air.revalidateItinerary(buildRevalidateItineraryRequest({ search, ...option }));
  const group = revalidated.itineraryGroups[0];
  const itinerary = group?.itineraries[0];
  if (itinerary === undefined) throw new Error('Revalidate no devolvió el itinerario');
  step(
    'itinerario',
    itinerary.legs.flatMap((leg) =>
      leg.schedules.map((s) => `${s.carrier.marketing}${s.carrier.marketingFlightNumber} ${s.departure.airport}-${s.arrival.airport}`),
    ),
  );
  return buildBookingFlightDetails({ group, itinerary });
}

function saveFixture() {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const name = `tickets.sandbox-${plan.variant}${result.ok ? '' : `-incompleto-${stamp}`}.json`;
  const content = { recordedAt: new Date().toISOString().slice(0, 10), environment: ENVIRONMENT, variant: plan.variant, steps, exchanges: recorder.exchanges };
  const { text, leaks } = scrubFixture(content, { anonymizer, tickets: pending.state?.tickets });
  if (leaks.length > 0) {
    console.error(`fixture ${name}: quedó ${leaks.join(', ')}, no se escribe`);
    return;
  }
  writeFileSync(new URL(`../test/fixtures/${name}`, import.meta.url), text);
  console.log(`fixture: test/fixtures/${name}`);
}

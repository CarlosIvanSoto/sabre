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
// Los requisitos de emisión en CERT están en wiki/concepts/emision-de-boletos.md, S8.
//
// Si se corta: .sabre-sandbox-pnr.json (en .gitignore) guarda el localizador, el PCC, la etapa y los
// boletos desde que existen, y se borra solo cuando la reserva queda sin vuelos y sin boletos
// vigentes. Mientras exista, el script no crea otra reserva. Para limpiar:
//
//   SABRE_TICKETS_STEP=cleanup SABRE_TICKETS_CONFIRM=limpiar-en-cert \
//     node --env-file=.env scripts/validate-tickets.mjs
//
// Un boleto que no se pudo anular deja la reserva viva, sin cancelar. Salida: 0 todo bien, 1 algo
// falló pero no queda nada en CERT, 2 no corrió, 3 hay que limpiar o revisar.
//
// Fixture: test/fixtures/tickets.sandbox-<corrida>.json, o `-incompleto` si algo falló. Anonimizada:
// no se escribe si queda un secreto, un localizador o un número de boleto.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { buildBookingFlightDetails, buildRevalidateItineraryRequest, Sabre } from '../dist/index.js';
import { createAnonymizer } from '../dist/testing.js';
import { fileTokenStore } from './file-token-store.mjs';
import { envCredentials } from './lib/env-credentials.mjs';
import { buildCreateRequest, CONFIRM_CLEANUP, CONFIRM_RUN, createRecordingFetch, describeError, describePlan, maskForConsole, parsePending, resolvePlan, runCleanup, runTickets, scrubFixture } from './lib/validate-tickets.mjs';

const ENVIRONMENT = 'sandbox';
const PNR_FILE = new URL('../.sabre-sandbox-pnr.json', import.meta.url);
const CLEANUP = `SABRE_TICKETS_STEP=cleanup SABRE_TICKETS_CONFIRM=${CONFIRM_CLEANUP} node --env-file=.env scripts/validate-tickets.mjs`;

const stop = (message, code = 2) => {
  console.error(message);
  process.exit(code);
};

// --- candados, sin red ---
const plan = resolvePlan(process.env, process.execArgv);
if (plan.error !== undefined) stop(plan.error);
let pendingState;
if (plan.step === 'run' && existsSync(PNR_FILE)) stop(`hay un PNR pendiente en ${PNR_FILE.pathname}. Límpialo antes:\n  ${CLEANUP}`);
if (plan.step === 'cleanup') {
  if (!existsSync(PNR_FILE)) stop('no hay ningún PNR pendiente: nada que limpiar');
  pendingState = parsePending(readFileSync(PNR_FILE, 'utf8'));
  if (pendingState.error !== undefined) stop(pendingState.error);
}
console.log(describePlan(plan).join('\n'));
if (!plan.confirmed) stop(`no se llamó a Sabre. Para correrlo, agrega SABRE_TICKETS_CONFIRM=${plan.step === 'run' ? CONFIRM_RUN : CONFIRM_CLEANUP}`);

// --- cliente y registro ---
const { credentials, secrets } = envCredentials();
const recorder = createRecordingFetch(fetch);
const sabre = new Sabre({ environment: ENVIRONMENT, credentials, fetch: recorder.fetch, retry: { maxRetries: 0 }, tokenStore: fileTokenStore });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let state = pendingState;
const pending = {
  save(next) {
    state = next;
    writeFileSync(PNR_FILE, `${JSON.stringify({ environment: ENVIRONMENT, ...next }, null, 2)}\n`, { mode: 0o600 });
  },
  clear: () => rmSync(PNR_FILE, { force: true }),
};
const steps = [];
const step = (name, value) => {
  steps.push({ step: name, value });
  console.log(`${name}: ${maskForConsole(value, state?.confirmationId)}`);
};
const explainPending = () => {
  if (!existsSync(PNR_FILE)) return;
  console.error(
    [
      `QUEDA ALGO EN CERT (etapa: ${state?.stage ?? 'desconocida'}, boletos conocidos: ${state?.tickets?.length ?? 0}).`,
      `El localizador y los boletos están en ${PNR_FILE.pathname}. No lo borres. Para limpiar:`,
      `  ${CLEANUP}`,
    ].join('\n'),
  );
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => {
    console.error(`\ninterrumpido (${signal}): una llamada en curso pudo haberse hecho en Sabre`);
    explainPending();
    process.exit(3);
  });
}

let result = { ok: false, clean: true };
try {
  result =
    plan.step === 'cleanup'
      ? await runCleanup({ sabre, state: pendingState, pending, step, sleep })
      : await runTickets({ sabre, plan, createRequest: buildCreateRequest(plan, await shop()), pending, step, sleep });
} catch (error) {
  step('error', describeError(error));
}
if (plan.step === 'run' && recorder.exchanges.length > 0) saveFixture();
explainPending();
if (!result.clean && !existsSync(PNR_FILE)) console.error('REVISA CERT: Create Booking se cortó y pudo dejar una reserva TEST/PASSENGER sin boleto');
console.log(`resultado: ${result.ok ? 'todo bien' : 'con fallos, revisa los pasos'}`);
process.exit(!result.clean || existsSync(PNR_FILE) ? 3 : result.ok ? 0 : 1);

/** BFM + Revalidate: el primer itinerario directo, a 30 días. Solo lecturas. */
async function shop() {
  const departure = `${new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)}T10:00:00`;
  const search = {
    OTA_AirLowFareSearchRQ: {
      Version: '5',
      POS: { Source: [{ PseudoCityCode: plan.targetPcc, RequestorID: { Type: '1', ID: '1', CompanyName: { Code: 'TN' } } }] },
      OriginDestinationInformation: [{ DepartureDateTime: departure, OriginLocation: { LocationCode: plan.origin }, DestinationLocation: { LocationCode: plan.destination } }],
      TravelPreferences: { MaxStopsQuantity: 0 },
      TravelerInfoSummary: { AirTravelerAvail: [{ PassengerTypeQuantity: [{ Code: 'ADT', Quantity: plan.passengers }] }] },
      TPA_Extensions: { IntelliSellTransaction: { RequestType: { Name: '50ITINS' } } },
    },
  };
  const found = await sabre.air.bargainFinderMax(search);
  const first = found.itineraryGroups.flatMap((group) => group.itineraries.map((itinerary) => ({ group, itinerary })))[0];
  if (first === undefined) throw new Error('BFM no devolvió itinerarios');
  const revalidated = await sabre.air.revalidateItinerary(buildRevalidateItineraryRequest({ search, ...first }));
  const group = revalidated.itineraryGroups[0];
  const itinerary = group?.itineraries[0];
  if (itinerary === undefined) throw new Error('Revalidate no devolvió el itinerario');
  step('itinerario', itinerary.legs.flatMap((leg) => leg.schedules.map((s) => `${s.carrier.marketing}${s.carrier.marketingFlightNumber} ${s.departure.airport}-${s.arrival.airport}`)));
  return buildBookingFlightDetails({ group, itinerary });
}

function saveFixture() {
  const name = `tickets.sandbox-${plan.variant}${result.ok ? '' : '-incompleto'}.json`;
  const anonymizer = createAnonymizer({ secrets: [...secrets, plan.targetPcc] });
  const content = { recordedAt: new Date().toISOString().slice(0, 10), environment: ENVIRONMENT, variant: plan.variant, steps, exchanges: recorder.exchanges };
  const { text, leaks } = scrubFixture(content, { anonymizer, tickets: state?.tickets });
  if (leaks.length > 0) {
    console.error(`fixture ${name}: quedó ${leaks.join(', ')}, no se escribe`);
    return;
  }
  writeFileSync(new URL(`../test/fixtures/${name}`, import.meta.url), text);
  console.log(`fixture: test/fixtures/${name}`);
}

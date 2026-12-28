// Subruta `sabre-client/testing`: herramientas para que los consumidores prueben su lógica de
// colas, de ventas del día, de Trip Search y de la búsqueda a la emisión sin red, y la anonimización de las respuestas grabadas. No entra en el bundle principal. Ver sabre-wiki/wiki/sdk/tier-3-sesion-y-colas-soap.md
// (punto 7) y wiki/sdk/configuracion-logging-y-build.md.
export { createQueueFake, QUEUE_FAKE_SELECTION_FUNCTIONS } from './queue-fake.js';
export type {
  QueueFake,
  QueueFakeActivity,
  QueueFakeCall,
  QueueFakeCommand,
  QueueFakeDailySalesDay,
  QueueFakeHistoryTransaction,
  QueueFakeItem,
  QueueFakeOptions,
  QueueFakePnr,
} from './queue-fake.js';
export type {
  QueueFakeBooking,
  QueueFakeDownlineCause,
  QueueFakeFulfillOutcome,
  QueueFakeNextOutcomes,
  QueueFakeTicket,
  QueueFakeTicketing,
  QueueFakeTicketingControl,
  QueueFakeVoidOutcome,
} from './booking-fake.js';
export type { QueueFakeTripSearch, QueueFakeTripSearchReservation } from './trip-search-fake.js';
export type {
  QueueFakeAirSegment,
  QueueFakeReservation,
  QueueFakeReservationUpdate,
  QueueFakeReservationUpdateOutcome,
  QueueFakeReservationUpdateUncertainReason,
} from './reservation-update-fake.js';
export { createAnonymizer, isSafeHostLine } from './anonymize.js';
export type { Anonymizer, AnonymizerLeak, AnonymizerOptions } from './anonymize.js';
export { queueFakePnrs } from './fixture-pnrs.js';
export { queueFixtures } from './fixtures.js';
export type { RecordedFixture, RecordedResponse } from './fixtures.js';
// Tipos de la entrada principal que aparecen en las firmas del fake: se reexportan para que quien
// solo importa `sabre-client/testing` pueda nombrarlos (#322).
export type { SabreUncertainOutcomeReason } from '../errors/index.js';
export type { QueueActivityCounters } from '../queue/queue-activity.js';
export type { QueueRef } from '../queue/queue-ref.js';
export type { DailySalesPaymentDetail, DailySalesPayments, DailySalesTransaction } from '../reporting/daily-sales-summary.js';
export type {
  ReservationHistoryAccounting,
  ReservationHistoryFlightSegment,
  ReservationHistorySeat,
  ReservationHistoryText,
  ReservationHistoryTransaction,
} from '../reservation/reservation-history.js';
export type { TripSearchErrorReason } from '../reservation/search-by-update-date.js';

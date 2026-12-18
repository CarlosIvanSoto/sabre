// Módulo de dominio `sabre.booking` (Booking Management API).
// Ver sabre-wiki/wiki/sdk/convenciones-de-nombres-y-versionado.md.
import type { RestTransport } from '../http/rest-transport.js';
import {
  cancelBooking,
  type CancelBookingOptions,
  type CancelBookingRequest,
  type CancelBookingResponse,
} from './cancel-booking.js';
import type { CreateBookingRequest } from './create-booking-request.js';
import { createBooking, type CreateBookingOptions, type CreateBookingResponse } from './create-booking.js';
import { getBooking, type GetBookingOptions, type GetBookingRequest, type GetBookingResponse } from './get-booking.js';

export class BookingManagement {
  readonly #transport: RestTransport;

  /** @internal Lo construye el cliente `Sabre`. */
  constructor(transport: RestTransport) {
    this.#transport = transport;
  }

  /**
   * Create Booking: crea la reserva. Para un itinerario de BFM/Revalidate, `flightDetails` se
   * arma con `buildBookingFlightDetails`.
   *
   * Nunca se reintenta automáticamente. Si la reserva se crea con avisos o errores no fatales,
   * no lanza: los devuelve en `warnings` y `errors`. Si no se crea, lanza `SabreBusinessError`.
   * Con `agency.ticketingPolicy: 'FUTURE_TICKETING'` y sin `agency.futureTicketingPolicy`, lanza
   * `TypeError` sin llamar a la red: Sabre lo rechaza seguro. Lo mismo con un asiento cuyo
   * `travelerIndex` no está en `travelers`. Un asiento con precio en Get Seats (ver
   * `buildBookingFlightDetails`) solo emite `sabre.booking.seat.priced` en `warn`.
   */
  create(request: CreateBookingRequest, options?: CreateBookingOptions): Promise<CreateBookingResponse> {
    return createBooking(this.#transport, request, options);
  }

  /**
   * Get Booking: lee la reserva por `confirmationId`. El `Booking` va en el primer nivel de la
   * respuesta, a diferencia de `create`. Usa `returnOnly` para pedir solo las secciones que
   * hacen falta: además acelera la respuesta.
   *
   * Si la reserva existe, no lanza: los avisos y errores parciales van en `warnings` y
   * `errors`. Si no existe o no se pudo leer (p. ej. `BOOKING_NOT_FOUND`), lanza
   * `SabreBusinessError`. Es una lectura: se reintenta ante fallos transitorios.
   */
  get(request: GetBookingRequest, options?: GetBookingOptions): Promise<GetBookingResponse> {
    return getBooking(this.#transport, request, options);
  }

  /**
   * Cancel Booking: cancela la reserva entera (`cancelAll: true`) o por `itemId` (p. ej. los
   * `flights[].itemId` de `get`). Valida antes de enviar las combinaciones que Sabre rechaza y,
   * si encuentra una, lanza `TypeError` sin llamar a la red.
   *
   * Nunca se reintenta automáticamente. Lanza `SabreBusinessError` si algo falló o si Sabre
   * responde `NO_ITEMS_CANCELLED` (no se canceló nada), aunque llegue como aviso. Con
   * `END_TRANSACTION_PROBLEM` en `warnings`, la confirmación quedó pendiente: verifica con `get`.
   *
   * **Void** (`flightTicketOperation: 'VOID'`, ADR-031): anula los boletos y es **irreversible**.
   * Con `cancelAll` y `HALT_ON_ERROR`, una sola llamada anula y cancela la reserva; `voidedTickets`
   * trae los números anulados (CERT, 2026-11-13). Un fallo de red, un 5xx, un 4xx del gateway que
   * no sea 400, 401, 403 ni 429 (`UNPARSEABLE`), un cuerpo ilegible o cortado, un abort o un
   * timeout con el request ya mandado, `END_TRANSACTION_PROBLEM` o
   * `INTERNAL_SERVER_TIMEOUT` (solos o con otro error, que va en `cause`), un error junto con
   * `voidedTickets` (`PARTIALLY_APPLIED`, con los anulados en `tickets`) o un 200 sin
   * `voidedTickets` que no sea un rechazo (`DOWNLINE_SERVICE_ERROR` o `UNPARSEABLE`) lanzan
   * `SabreUncertainOutcomeError`: no se sabe si se anuló, o si se anuló todo.
   * Sin `voidedTickets`, es un rechazo (`SabreBusinessError`) solo si Sabre dice que no hizo nada
   * (`NO_ITEMS_CANCELLED`, `NO_TICKETS_VOIDED`) o si todo lo que trae, avisos incluidos (menos
   * `CLOSE_SESSION_WARNING`), es de categoría `BAD_REQUEST` o `RESOURCE_NOT_FOUND`; nunca si hay
   * algo ilegible en `errors` o en `voidedTickets`. `SYSTEM_SLOW_DOWN` es incierto siempre,
   * y `UNABLE_TO_VOID_TICKET` solo, también. Si falla el token y el void nunca se mandó, sale el
   * error original. Un 400, 401, 403 o 429 lanza `SabreGatewayError` con `retryable: false`.
   * Verifica con `get` antes de reintentar: en `flightTickets`, un boleto anulado tiene
   * `ticketStatusCode: 'TV'`. No sirve `sabre.tickets.verify`, que responde si se emitió.
   *
   * `VOID` sobre una reserva sin boletos lanza `NO_ITEMS_CANCELLED` con `UNABLE_TO_VOID_TICKET` y
   * **no cancela nada**: para una reserva sin emitir, cancela sin `VOID`.
   */
  cancel(request: CancelBookingRequest, options?: CancelBookingOptions): Promise<CancelBookingResponse> {
    return cancelBooking(this.#transport, request, options);
  }
}

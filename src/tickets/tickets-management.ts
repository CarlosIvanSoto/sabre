// Módulo de dominio `sabre.tickets`: emisión, verificación y void (ADR-019, ADR-031).
import type { RestTransport } from '../http/rest-transport.js';
import { type FulfillTicketsOptions, type FulfillTicketsRequest, type FulfillTicketsResponse, fulfillTickets } from './fulfill-tickets.js';
import { type VerifyTicketsOptions, type VerifyTicketsRequest, type VerifyTicketsResponse, verifyTickets } from './verify-tickets.js';
import { voidTickets, type VoidTicketsOptions, type VoidTicketsRequest, type VoidTicketsResponse } from './void-tickets.js';

export class TicketsManagement {
  readonly #transport: RestTransport;

  /** @internal Lo construye el cliente `Sabre`. */
  constructor(transport: RestTransport) {
    this.#transport = transport;
  }

  /**
   * Fulfill Flight Tickets: emite los boletos (y EMD) de una reserva con su PQ guardado. **Mueve
   * dinero y nunca se reintenta**, ni ante un fallo de transporte ni ante un error que Sabre marque
   * como temporal (ADR-031). Pasar `retry.maxRetries` distinto de 0 lanza `TypeError` sin red.
   *
   * El SDK manda `acceptPriceChanges: false` y `priceQuoteExpirationMethod: 'Quit'` salvo que se
   * pasen otros valores: una emisión automática no paga un precio que nadie vio.
   *
   * Desenlaces:
   * - **Emitido** (`status: 'issued'`): todos los boletos con `isCommitted: true`.
   * - **Parcial** (`status: 'partial'`): hay boletos emitidos y algo faltó (`PARTIAL_FULFILLMENT`
   *   o un error junto con boletos). **No es una emisión completa**: hay pasajeros sin boleto.
   *   Guarda los emitidos y verifica antes de completar.
   * - **No emitido**: lanza `SabreBusinessError` (p. ej. `PRICE_MISMATCH`, `BOOKING_FULFILLED`) o
   *   `SabreGatewayError` (400, 401, 403, 429), con `retryable: false`.
   * - **Incierto**: lanza `SabreUncertainOutcomeError`. Verifica con `verify`, pasando sus
   *   `tickets` como `expectedTickets`, antes de pensar en reintentar. Incluye cualquier otro 4xx
   *   del gateway (p. ej. 404, 408, 409 o 499), con `reason: 'UNPARSEABLE'` y el
   *   `SabreGatewayError` en `cause`.
   *
   * `BOOKING_FULFILLED` quiere decir que la reserva ya tiene boletos, **no** que sean de esta
   * emisión: verifica con `verify`. Los errores de configuración del PCC (comisión, impresora,
   * Secure Flight) llegan como `DOWNLINE_SERVICE_ERROR` y hoy se tratan como incierto (CERT,
   * 2026-11-12).
   */
  fulfill(request: FulfillTicketsRequest, options?: FulfillTicketsOptions): Promise<FulfillTicketsResponse> {
    return fulfillTickets(this.#transport, request, options);
  }

  /**
   * ¿Se emitió? Lee la reserva con Get Booking y devuelve `issued`, `notCommitted` o `notFound`,
   * por el `ticketStatusCode` de cada boleto. Nunca emite. Un `notFound` no prueba que no se haya
   * emitido: ver `VerifyTicketsResponse`.
   */
  verify(request: VerifyTicketsRequest, options?: VerifyTicketsOptions): Promise<VerifyTicketsResponse> {
    return verifyTickets(this.#transport, request, options);
  }

  /**
   * Void Flight Tickets: anula boletos **sin cancelar la reserva**, para reemitir sobre el mismo
   * PNR. Recibe `tickets` (de 1 a 12 sin repetir, de la misma reserva) o `confirmationId` (todos
   * los de la reserva), nunca los dos. Para anular y cancelar en una llamada,
   * `sabre.booking.cancel` con `flightTicketOperation: 'VOID'`.
   *
   * **Es irreversible y nunca se reintenta** (ADR-031). Si falla un boleto de la lista, los
   * anteriores ya pudieron quedar anulados aunque la respuesta traiga un error: verifica también
   * después de un `SabreBusinessError`. Pasar `retry.maxRetries` distinto de 0 lanza `TypeError`
   * sin red.
   *
   * Desenlaces:
   * - **Anulado**: devuelve `voidedTickets` y `status`. `voided` es todo lo pedido; `partial`, solo
   *   con `ALLOW_PARTIAL_CANCEL`, es que faltó alguno. Sabre puede avisarlo en `warnings` como
   *   `UNABLE_TO_VOID_TICKET`, o no: compara tu lista con `voidedTickets`. Por `confirmationId`,
   *   `voided` con otros avisos no confirma que no faltara alguno.
   * - **Rechazado**, no se anuló nada: `SabreGatewayError` (400, 401, 403, 429, con
   *   `retryable: false`), o `SabreBusinessError` con un 200 sin `voidedTickets`, solo si Sabre dice que no hizo nada
   *   (`NO_TICKETS_VOIDED`, que manda como aviso; la causa va en `errors`), si todo lo que trae,
   *   avisos incluidos (menos `CLOSE_SESSION_WARNING`), es de categoría `BAD_REQUEST` o
   *   `RESOURCE_NOT_FOUND`, o si es `UNABLE_TO_VOID_TICKET` y pediste **un solo boleto** por número.
   *   Nunca si trae algo ilegible. Si falla el token y el void nunca se mandó, sale el error
   *   original.
   * - **Incierto**: lanza `SabreUncertainOutcomeError` con `operation: 'tickets.void'`. Pasa con
   *   un fallo de red, cualquier HTTP `>= 500`, cualquier otro 4xx (p. ej. 404, 408, 409 o 499,
   *   con `reason: 'UNPARSEABLE'`), un cuerpo ilegible o cortado, un abort o un timeout con el
   *   request ya mandado, y con estas respuestas 200:
   *   - `END_TRANSACTION_PROBLEM` o `INTERNAL_SERVER_TIMEOUT`, con esa `reason`, aunque
   *     lleguen como aviso;
   *   - `PARTIALLY_APPLIED`: un error junto con `voidedTickets`, o, sin `ALLOW_PARTIAL_CANCEL`,
   *     menos boletos que los pedidos o un aviso `UNABLE_TO_VOID_TICKET`. Sus
   *     `tickets` son los que Sabre reportó como anulados;
   *   - `DOWNLINE_SERVICE_ERROR` sin `voidedTickets`, con esa `reason`;
   *   - `UNPARSEABLE`: cualquier otro 200 sin `voidedTickets` que no sea un rechazo. Incluye un
   *     `UNABLE_TO_VOID_TICKET` cuando podía haber más de un boleto.
   *
   *   `SYSTEM_SLOW_DOWN` es incierto siempre, aunque llegue como aviso o con `NO_TICKETS_VOIDED`:
   *   `PARTIALLY_APPLIED` con `voidedTickets`, y `UNPARSEABLE` sin ellos.
   *
   *   El `SabreBusinessError` va en `cause`, si lo hay. Por `tickets`, su `confirmationId` es `''` y
   *   los boletos pedidos van en `requestedTickets`.
   *
   * Para verificar, lee la reserva con `sabre.booking.get` y mira el `ticketStatusCode` de cada
   * boleto: `TV` es anulado. `verify` no sirve aquí: responde si se emitió. `isTicketed` sigue
   * en `true` después del void (CERT).
   *
   * No anula boletos NDC. El PCC necesita AUTO-END y AUTO-ER inactivos.
   */
  void(request: VoidTicketsRequest, options?: VoidTicketsOptions): Promise<VoidTicketsResponse> {
    return voidTickets(this.#transport, request, options);
  }
}

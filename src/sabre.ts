// Cliente REST. Ver ADR-002.
import { Air } from './air/air.js';
import { AuthManager } from './auth/auth-manager.js';
import { BookingManagement } from './booking/booking-management.js';
import { type ResolvedConfig, resolveConfig, type SabreConfig, type SabreEnvironment } from './config.js';
import { RestTransport } from './http/rest-transport.js';
import { TicketsManagement } from './tickets/tickets-management.js';

export class Sabre {
  readonly #config: ResolvedConfig;
  readonly #transport: RestTransport;
  /** Air services: shopping, revalidation. */
  readonly air: Air;
  /** Booking Management: booking creation. */
  readonly booking: BookingManagement;
  /**
   * Ticket issuance (Fulfill Flight Tickets), its verification and its void (Void Flight Tickets).
   * It moves money: see ADR-031.
   */
  readonly tickets: TicketsManagement;

  constructor(config: SabreConfig) {
    this.#config = resolveConfig(config);
    this.#transport = new RestTransport(this.#config);
    // Toda request lleva `Authorization: Bearer <token>`, salvo la propia de token (`auth: false`).
    const auth = new AuthManager(this.#config, this.#transport);
    this.#transport.setAuthorizationProvider(auth.bearerProvider());
    this.air = new Air(this.#transport);
    this.booking = new BookingManagement(this.#transport);
    this.tickets = new TicketsManagement(this.#transport);
  }

  get environment(): SabreEnvironment {
    return this.#config.environment;
  }

  get baseUrl(): string {
    return this.#config.baseUrl;
  }
}

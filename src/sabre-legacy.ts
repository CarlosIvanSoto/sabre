// Cliente SOAP. Ver ADR-002 y ADR-018.
import { type ResolvedConfig, resolveConfig, type SabreConfig, type SabreEnvironment } from './config.js';
import { SoapTransport } from './http/soap-transport.js';
import { resolveSessionCredentials, type SessionCredentials } from './session/credentials.js';
import { type OpenSessionOptions, openSession, type SabreSession } from './session/session.js';

export class SabreLegacy {
  readonly #config: ResolvedConfig;
  /** Usuario, PCC, domain y versión de `SessionCreateRQ`, validados al crear el cliente. */
  readonly #session: Readonly<SessionCredentials>;
  readonly #transport: SoapTransport;

  /**
   * Takes the same config as `Sabre`. The user, PCC and domain of the session come from
   * `credentials.username` (`V1:<user>:<PCC>:<domain>` or `<user>-<PCC>-<domain>`), and the version
   * of `SessionCreateRQ` from the credentials: 2.0.0 with `clientId` and `clientSecret`, 1.0.0
   * without them. An invalid config throws `TypeError` here, without calling the network.
   */
  constructor(config: SabreConfig) {
    this.#config = resolveConfig(config);
    this.#session = Object.freeze(resolveSessionCredentials(this.#config.credentials));
    this.#transport = new SoapTransport(this.#config);
  }

  get environment(): SabreEnvironment {
    return this.#config.environment;
  }

  /** SOAP endpoint of the environment. */
  get baseUrl(): string {
    return this.#config.soapBaseUrl;
  }

  /**
   * Opens a SOAP session. Whoever opens it closes it:
   * `try { … } finally { await session.close() }`. For the common case, `withSession` closes it for
   * you. With `keepAlive: true`, it sends a ping after 13 minutes of inactivity.
   */
  openSession(options: OpenSessionOptions = {}): Promise<SabreSession> {
    return openSession(this.#transport, this.#session, options);
  }

  /**
   * Opens a session, lends it to the callback and closes it in a `finally`. Returns what the
   * callback returns and propagates its error. If the close fails, it emits
   * `sabre.session.closeFailed` at `warn` and does not override the result or the error of the
   * callback.
   *
   * The close uses the client's `timeoutInMs`, even after a call with a shorter one: if Sabre is
   * hanging, the result or the error of the callback can take that much longer to arrive (80 s by
   * default).
   */
  async withSession<T>(callback: (session: SabreSession) => Promise<T>): Promise<T> {
    const session = await this.openSession();
    let result: T;
    try {
      result = await callback(session);
    } catch (error) {
      await this.#closeQuietly(session);
      throw error;
    }
    await this.#closeQuietly(session);
    return result;
  }

  async #closeQuietly(session: SabreSession): Promise<void> {
    try {
      await session.close();
    } catch (error) {
      this.#transport.log.emit('warn', 'sabre.session.closeFailed', { error });
    }
  }
}

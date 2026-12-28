// Send Sabre Command (`SabreCommandLLSRQ` 2.0.0): un comando de host dentro de la sesión, con la
// pantalla como texto crudo. Ver ADR-021 y wiki/entities/send-sabre-command.md. Request como
// `sabre-legacy-client@1.0.8` y el script de configuración de agencia del 2026-11-03.
import type { RequestOptions } from '../air/bargain-finder-max.js';
import { SabreGatewayError, type SabreWarning } from '../errors/index.js';
import { respondedAtField, type SoapResponse, textOf, untrimmedPayload } from '../http/soap-transport.js';
import { xmlEscape } from '../http/xml-escape.js';
import { MAX_COMMAND_LENGTH, sabreCommandLength } from './command-length.js';
import type { SessionRequest } from './session.js';

export const SABRE_COMMAND_SERVICE = 'sabreCommand';
const NAMESPACE = 'http://webservices.sabre.com/sabreXML/2011/10';

export interface SabreCommandOptions extends RequestOptions {
  /**
   * `true` only if the command is a read (`W/PT¥*`, `DC¥…`): the retry policy then applies to it.
   * Default: `false`, because the SDK does not know whether a command changes anything.
   */
  idempotent?: boolean;
}

export interface SabreCommandResponse {
  /**
   * The screen as Sabre returns it (`Response`), not interpreted and not trimmed: screens are
   * aligned by column and can start with a space (` 17MAR  WED…`). Trimming is up to the reader. A
   * host message (`DUTY CODE 9 REQUIRED`, `FORMAT`) comes here: it does not throw.
   */
  text: string;
  /** The `stl:Warning` items of the response. They do not throw. */
  warnings: SabreWarning[];
  /** `eb:MessageId` of the response, which Sabre support asks for. */
  messageId: string | undefined;
  /**
   * `eb:Timestamp` of Sabre's response, in ISO 8601 UTC (`"2026-11-06T17:34:16Z"`). Unlike the host
   * dates, it has a year and a zone. Missing if Sabre does not send it.
   */
  respondedAt?: string;
}

function fail(message: string): never {
  throw new TypeError(`sabre-client: ${message}`);
}

/** Cuerpo de `SabreCommandLLSRQ`: el comando va tal cual, escapado para XML y sin transformar. */
export function sabreCommandPayload(command: string): string {
  return `<SabreCommandLLSRQ xmlns="${NAMESPACE}" Version="2.0.0" ReturnHostCommand="true"><Request Output="SCREEN"><HostCommand>${xmlEscape(command)}</HostCommand></Request></SabreCommandLLSRQ>`;
}

/**
 * Lo único del comando que va al log: lo que está antes del primer `¥`, `‡` o espacio, cortado a
 * 4 caracteres (`W/PT`, `DC`, `*IM`, `SI9`). Un comando sin separador puede traer un localizador
 * o un nombre (`*ABC123`, `N-SMITH/JOHN`); el corte deja solo el principio.
 */
export function commandToken(command: string): string {
  return (command.trim().split(/[¥‡\s]/u)[0] ?? '').slice(0, 4);
}

/** Valida el comando y arma la request. Sin reintento salvo `idempotent: true`. */
export function sabreCommandRequest(command: string, options: SabreCommandOptions): SessionRequest {
  if (typeof command !== 'string' || command.trim() === '') fail('command is required and must be a non-empty string');
  const length = sabreCommandLength(command);
  if (length > MAX_COMMAND_LENGTH) {
    fail(
      `command is ${length} long and the maximum is ${MAX_COMMAND_LENGTH} (!, %, $, &, ¥ and § count as 2); Sabre would answer REQUEST EXCEEDED MAXIMUM LENGTH`,
    );
  }
  const { idempotent = false, ...requestOptions } = options;
  if (typeof idempotent !== 'boolean') fail('idempotent must be a boolean');
  return {
    service: SABRE_COMMAND_SERVICE,
    action: 'SabreCommandLLSRQ',
    payload: sabreCommandPayload(command),
    idempotent,
    operation: 'command',
    ...requestOptions,
  };
}

/**
 * Lee `SabreCommandLLSRS`: solo la pantalla, los avisos y el `MessageId`. La pantalla sale de un
 * parseo sin recorte (`untrimmedPayload`), no del payload compartido. Sin `Response` la pantalla
 * queda vacía. Otro elemento en el `Body` es una respuesta que el SDK no entiende.
 */
export function parseSabreCommandResponse(response: SoapResponse): SabreCommandResponse {
  if (response.payloadName !== 'SabreCommandLLSRS') {
    throw new SabreGatewayError(`${SABRE_COMMAND_SERVICE}: unrecognized response (${response.payloadName})`, {
      protocol: 'soap',
      status: response.status,
      retryable: false,
      raw: response.raw,
    });
  }
  return {
    text: textOf((untrimmedPayload(response.raw) ?? response.payload).Response) ?? '',
    warnings: response.warnings,
    messageId: response.messageId,
    ...respondedAtField(response.raw),
  };
}

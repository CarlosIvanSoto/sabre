// Arma el `credentials` de la config a partir de un solo juego de partes. El mismo objeto sirve
// para `Sabre` (REST) y para `SabreLegacy` (SOAP); la versión de OAuth solo cambia el formato
// del username. Ver ADR-010 (#134) y wiki/entities/oauth-token-create.md (formato del EPR
// por versión).
import type { SabreAuthVersion, SabreCredentials, SabreCredentialsV2 } from '../config.js';
import { isPseudoCityCode } from '../session/credentials.js';

/** What the v2 and v3 options of `buildCredentials` share. */
export interface BuildCredentialsOptionsBase {
  /** EPR user, without PCC or domain. */
  user: string;
  /** PCC of the EPR (the *group*): 3 or 4 alphanumeric characters. */
  pcc: string;
  /** Domain of the EPR. Default: `'AA'`. */
  domain?: string;
  /** EPR password. */
  password: string;
}

/** Parts for OAuth Token Create v3 (default): `clientId` and `clientSecret` are required. */
export interface BuildCredentialsOptionsV3 extends BuildCredentialsOptionsBase {
  authVersion?: 'v3';
  clientId: string;
  clientSecret: string;
}

/**
 * Parts for OAuth Token Create v2: `clientId`/`clientSecret` are optional. REST ignores them, but
 * if both are present, `SabreLegacy` opens the session with `SessionCreateRQ` 2.0.0.
 */
export interface BuildCredentialsOptionsV2 extends BuildCredentialsOptionsBase {
  authVersion: 'v2';
  clientId?: string;
  clientSecret?: string;
}

export type BuildCredentialsOptions = BuildCredentialsOptionsV3 | BuildCredentialsOptionsV2;

/** What `buildCredentials` returns for v3: it carries `authVersion: 'v3'`. */
export type BuiltCredentialsV3 = SabreCredentials & { authVersion: 'v3' };

/**
 * What `buildCredentials` returns for v2: it carries `authVersion: 'v2'`, so the config does not
 * need to repeat it (#148).
 */
export type BuiltCredentialsV2 = SabreCredentialsV2 & { authVersion: 'v2' };

const DEFAULT_DOMAIN = 'AA';

function fail(message: string): never {
  throw new TypeError(`sabre-client: ${message}`);
}

function requireString(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || value.trim() === '') fail(`${field} is required and must be a non-empty string`);
}

/**
 * Builds the `credentials` for `Sabre` and `SabreLegacy` from the EPR user, PCC, domain and
 * password, plus `clientId`/`clientSecret` when there are any. The username becomes
 * `<user>-<PCC>-<domain>` (v3) or `V1:<user>:<PCC>:<domain>` (v2). It does not read environment
 * variables or touch the network; an invalid value throws `TypeError` without repeating secrets.
 * The result carries `authVersion`, which the config uses if it has none of its own.
 */
export function buildCredentials(options: BuildCredentialsOptionsV3): BuiltCredentialsV3;
export function buildCredentials(options: BuildCredentialsOptionsV2): BuiltCredentialsV2;
export function buildCredentials(options: BuildCredentialsOptions): BuiltCredentialsV3 | BuiltCredentialsV2;
export function buildCredentials(options: BuildCredentialsOptions): BuiltCredentialsV3 | BuiltCredentialsV2 {
  if (typeof options !== 'object' || options === null) fail('buildCredentials takes an object');

  const authVersion: SabreAuthVersion = options.authVersion ?? 'v3';
  if (authVersion !== 'v3' && authVersion !== 'v2') {
    fail(`authVersion must be 'v3' or 'v2' (received: ${JSON.stringify(authVersion)})`);
  }

  const { user, pcc, password, clientId, clientSecret } = options;
  const domain = options.domain ?? DEFAULT_DOMAIN;
  requireString(user, 'user');
  requireString(password, 'password');
  if (!isPseudoCityCode(pcc)) fail('pcc must have 3 or 4 alphanumeric characters');
  requireString(domain, 'domain');
  // El username se lee de derecha a izquierda: un separador en el domain lo partiría mal.
  if (/[-:]/.test(domain)) fail("domain cannot contain '-' or ':'");

  if ((clientId === undefined) !== (clientSecret === undefined)) {
    fail('clientId and clientSecret go together: pass both or neither');
  }
  if (authVersion === 'v3' || clientId !== undefined) {
    requireString(clientId, authVersion === 'v3' ? 'clientId (required with authVersion v3)' : 'clientId');
    requireString(clientSecret, authVersion === 'v3' ? 'clientSecret (required with authVersion v3)' : 'clientSecret');
  }

  const username = authVersion === 'v3' ? `${user}-${pcc}-${domain}` : `V1:${user}:${pcc}:${domain}`;
  if (authVersion === 'v3') return { authVersion, clientId: clientId!, clientSecret: clientSecret!, username, password };
  return clientId === undefined ? { authVersion, username, password } : { authVersion, clientId, clientSecret: clientSecret!, username, password };
}

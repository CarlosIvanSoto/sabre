// Config explícita del consumidor; el SDK nunca lee variables de entorno.
// Ver ADR-010.
import type { SabreTokenStore } from './auth/token-store.js';
import { DEFAULT_RETRY, type RetryOptions, validateRetryOptions } from './http/retry.js';
import { DEFAULT_TIMEOUT_MS, validateTimeout } from './http/timeout.js';
import type { SabreLogger } from './logging/index.js';

export type SabreEnvironment = 'sandbox' | 'production';

export type SabreAuthVersion = 'v3' | 'v2';

/** Credentials for OAuth Token Create v3: Client ID/Secret plus the EPR user. */
export interface SabreCredentials {
  /**
   * OAuth version they were built for. `buildCredentials` sets it; the config uses it when it has
   * no `authVersion` of its own.
   */
  authVersion?: 'v3';
  clientId: string;
  clientSecret: string;
  /** EPR user. */
  username: string;
  /** EPR password. */
  password: string;
}

/** Credentials for OAuth Token Create v2: EPR only; `clientId`/`clientSecret` are ignored. */
export interface SabreCredentialsV2 {
  /**
   * OAuth version they were built for. `buildCredentials` sets it, and with it the config does not
   * need to repeat `authVersion: 'v2'`.
   */
  authVersion?: 'v2';
  clientId?: string;
  clientSecret?: string;
  /** EPR user. */
  username: string;
  /** EPR password. */
  password: string;
}

/** What every variant of `SabreConfig` shares: everything except the credentials. */
export interface SabreConfigBase {
  environment: SabreEnvironment;
  logger?: SabreLogger;
  /** Default retries of the client; each request can override them. */
  retry?: Partial<RetryOptions>;
  /**
   * Timeout of each HTTP attempt, in milliseconds, response body included. Default: 80000 (80 s),
   * in REST and SOAP. Every retry gets its own timeout, and every request can override it.
   * `Infinity` disables it.
   *
   * A REST read that times out throws `SabreGatewayError` with `retryable: true`, after its retries.
   * A read in a SOAP session is not retried after a timeout, and throws it with `retryable: false`. An
   * issuance, a void or a PNR update that times out once sent throws `SabreUncertainOutcomeError`.
   */
  timeoutInMs?: number;
  /** `fetch` to use instead of the global one (tests, proxies, edge runtimes). */
  fetch?: typeof fetch;
  /**
   * Token store, to reuse the token across processes (scripts, serverless). Without it, the token
   * is cached in memory only.
   */
  tokenStore?: SabreTokenStore;
}

/** OAuth Token Create v3 (default). */
export interface SabreConfigV3 extends SabreConfigBase {
  authVersion?: 'v3';
  credentials: SabreCredentials;
}

/** OAuth Token Create v2. */
export interface SabreConfigV2 extends SabreConfigBase {
  authVersion: 'v2';
  credentials: SabreCredentialsV2;
}

/**
 * OAuth Token Create v2 without `authVersion` in the config: the version comes from the
 * credentials, as returned by `buildCredentials({ authVersion: 'v2', … })`.
 */
export interface SabreConfigV2FromCredentials extends SabreConfigBase {
  authVersion?: never;
  credentials: SabreCredentialsV2 & { authVersion: 'v2' };
}

/**
 * Credentials that carry their version, without knowing which one at compile time: what
 * `buildCredentials(options: BuildCredentialsOptions)` returns. It is a single type and not the
 * union `BuiltCredentialsV3 | BuiltCredentialsV2`: with the union, TypeScript would also accept an
 * unmarked `SabreCredentialsV2`, because it takes its optional `authVersion` as the discriminant.
 * In exchange, the type does not require `clientId`/`clientSecret` with `'v3'`: `resolveConfig`
 * validates that.
 */
export interface SabreCredentialsAnyVersion {
  authVersion: SabreAuthVersion;
  clientId?: string;
  clientSecret?: string;
  username: string;
  password: string;
}

/**
 * Config without `authVersion`, with credentials from `buildCredentials` whose version is not known
 * at compile time. The version comes from the mark on the credentials at runtime (#159).
 */
export interface SabreConfigFromCredentials extends SabreConfigBase {
  authVersion?: never;
  credentials: SabreCredentialsAnyVersion;
}

/**
 * Client config, discriminated by `authVersion`: the one in the config or, if missing, the one in
 * `credentials`. With neither, it is v3.
 */
export type SabreConfig = SabreConfigV3 | SabreConfigV2 | SabreConfigV2FromCredentials | SabreConfigFromCredentials;

export const BASE_URLS: Readonly<Record<SabreEnvironment, string>> = Object.freeze({
  sandbox: 'https://api.cert.platform.sabre.com',
  production: 'https://api.platform.sabre.com',
});

/** Endpoints SOAP de `SabreLegacy` (ver entornos-y-certificacion). */
export const SOAP_BASE_URLS: Readonly<Record<SabreEnvironment, string>> = Object.freeze({
  sandbox: 'https://webservices.cert.platform.sabre.com',
  production: 'https://webservices.platform.sabre.com',
});

/** Config validada y con defaults aplicados. */
export interface ResolvedConfig {
  credentials: Readonly<SabreCredentials | SabreCredentialsV2>;
  environment: SabreEnvironment;
  baseUrl: string;
  soapBaseUrl: string;
  authVersion: SabreAuthVersion;
  logger: SabreLogger | undefined;
  retry: Readonly<RetryOptions>;
  /** Por intento; `Infinity` si está desactivado. */
  timeoutInMs: number;
  fetch: typeof fetch;
  tokenStore: SabreTokenStore | undefined;
}

const LOGGER_METHODS = ['debug', 'info', 'warn', 'error'] as const;

function fail(message: string): never {
  throw new TypeError(`sabre-client: ${message}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function requireString(value: unknown, field: string): void {
  if (typeof value !== 'string' || value.trim() === '') fail(`${field} is required and must be a non-empty string`);
}

export function resolveConfig(config: SabreConfig): ResolvedConfig {
  if (!isObject(config)) fail('the config must be an object');

  const { environment } = config;
  if (environment !== 'sandbox' && environment !== 'production') {
    fail(`environment must be 'sandbox' or 'production' (received: ${JSON.stringify(environment)})`);
  }

  const configVersion = config.authVersion ?? undefined;
  if (configVersion !== undefined && configVersion !== 'v3' && configVersion !== 'v2') {
    fail(`authVersion must be 'v3' or 'v2' (received: ${JSON.stringify(configVersion)})`);
  }

  const { credentials } = config;
  if (!isObject(credentials)) fail('credentials is required');
  // La marca que pone `buildCredentials`: evita repetir `authVersion` en la config (#148).
  const credentialsVersion = credentials.authVersion ?? undefined;
  if (credentialsVersion !== undefined && credentialsVersion !== 'v3' && credentialsVersion !== 'v2') {
    fail(`credentials.authVersion must be 'v3' or 'v2' (received: ${JSON.stringify(credentialsVersion)})`);
  }
  if (configVersion !== undefined && credentialsVersion !== undefined && configVersion !== credentialsVersion) {
    fail(`authVersion '${configVersion}' does not match credentials.authVersion '${credentialsVersion}'`);
  }
  const authVersion: SabreAuthVersion = configVersion ?? credentialsVersion ?? 'v3';
  requireString(credentials.username, 'credentials.username');
  requireString(credentials.password, 'credentials.password');
  if (authVersion === 'v3') {
    requireString(credentials.clientId, 'credentials.clientId (required with authVersion v3)');
    requireString(credentials.clientSecret, 'credentials.clientSecret (required with authVersion v3)');
  }

  const { logger } = config;
  if (logger !== undefined) {
    if (!isObject(logger)) fail('logger must be an object with debug/info/warn/error');
    for (const method of LOGGER_METHODS) {
      if (typeof logger[method] !== 'function') fail(`logger.${method} must be a function`);
    }
  }

  if (config.retry !== undefined) {
    if (!isObject(config.retry)) fail('retry must be an object');
    validateRetryOptions(config.retry, 'retry');
  }

  if (config.timeoutInMs !== undefined) validateTimeout(config.timeoutInMs);

  const { tokenStore } = config;
  if (tokenStore !== undefined) {
    if (!isObject(tokenStore) || typeof tokenStore.get !== 'function' || typeof tokenStore.set !== 'function') {
      fail('tokenStore must be an object with get(key) and set(key, token)');
    }
  }

  const fetchImpl = config.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') fail('no fetch available: pass config.fetch');

  return {
    // Ya validado arriba: con v3 trae clientId/clientSecret; la marca de versión ya se resolvió.
    credentials: Object.freeze({ ...credentials }) as SabreCredentials | SabreCredentialsV2,
    environment,
    baseUrl: BASE_URLS[environment],
    soapBaseUrl: SOAP_BASE_URLS[environment],
    authVersion,
    logger,
    retry: Object.freeze({ ...DEFAULT_RETRY, ...definedOnly(config.retry ?? {}) }),
    timeoutInMs: config.timeoutInMs ?? DEFAULT_TIMEOUT_MS,
    // Enlazado al global para evitar "Illegal invocation" en algunos runtimes.
    fetch: config.fetch ?? globalThis.fetch.bind(globalThis),
    tokenStore,
  };
}

/** Quita claves con valor `undefined` para que no pisen los defaults. */
export function definedOnly<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

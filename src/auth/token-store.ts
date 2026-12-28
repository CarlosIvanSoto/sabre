// Almacén de token inyectable por el consumidor. Ver ADR-008,
// sección "Decisiones de la Fase 4" (decisión B).
import type { SabreAuthVersion, SabreCredentials, SabreCredentialsV2, SabreEnvironment } from '../config.js';

/** ATK token exactly as it is stored: absolute times, so that another process knows how long it has left. */
export interface StoredToken {
  accessToken: string;
  /** When it was obtained, in ms since the epoch. */
  obtainedAt: number;
  /** When it expires, in ms since the epoch. */
  expiresAt: number;
}

/**
 * Token store provided by the consumer (file, Redis, KV…). The SDK ships no implementations.
 *
 * `key` identifies the configuration (environment, OAuth version and credential, without secrets):
 * one store can serve several clients without mixing their tokens. The token is a secret:
 * protecting it inside the store is the consumer's responsibility.
 *
 * If `get` or `set` throws, the SDK carries on with its in-memory cache: the store never breaks a
 * call.
 */
export interface SabreTokenStore {
  get(key: string): Promise<StoredToken | undefined>;
  set(key: string, token: StoredToken): Promise<void>;
}

/**
 * `sabre-client:<environment>:<authVersion>:<hash>`, donde `hash` son los primeros 16 bytes
 * en hex del SHA-256 del username EPR (y del clientId en v3). No contiene secretos.
 */
export async function tokenStoreKey(
  environment: SabreEnvironment,
  authVersion: SabreAuthVersion,
  credentials: Readonly<SabreCredentials | SabreCredentialsV2>,
): Promise<string> {
  const identity = authVersion === 'v3' ? `${credentials.clientId}\n${credentials.username}` : credentials.username;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  const hash = [...new Uint8Array(digest).slice(0, 16)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `sabre-client:${environment}:${authVersion}:${hash}`;
}

/** Un valor de `get` que no tenga la forma de `StoredToken` se ignora. */
export function isStoredToken(value: unknown): value is StoredToken {
  if (typeof value !== 'object' || value === null) return false;
  const { accessToken, obtainedAt, expiresAt } = value as Record<string, unknown>;
  return (
    typeof accessToken === 'string' &&
    accessToken !== '' &&
    typeof obtainedAt === 'number' &&
    typeof expiresAt === 'number' &&
    Number.isFinite(obtainedAt) &&
    expiresAt > obtainedAt
  );
}

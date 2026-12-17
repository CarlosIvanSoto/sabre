/**
 * Un `timestamp` de Sabre en ISO 8601 UTC. Sabre lo manda sin zona y en UTC, así que se le agrega
 * `Z`; con una zona explícita queda tal cual. Si no tiene forma de fecha y hora, `undefined`.
 */
export function utcTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:\d{2})?$/.exec(value);
  return match === null ? undefined : `${match[1]}${match[2] ?? 'Z'}`;
}

// Fechas de host sin año → strings ISO, con la regla del año. Ver
// ADR-018 (punto 3 y decisiones de la revisión).

/**
 * How the year is chosen when the text does not have one:
 *
 * - `'past'`: the most recent date that is not later than `referenceDate` (the same day counts). It
 *   is the rule for things that already happened: the received-from line, `placedAt` and
 *   `countedAt`.
 * - `'nearest'`: the date closest to `referenceDate`, forward or backward, within ±6 months. It is
 *   the rule for segments and for the ticketing deadline (`T-`, `TAW`). On a tie, the future date
 *   wins.
 */
export type HostDateDirection = 'past' | 'nearest';

export interface ResolveHostDateOptions {
  /** Rule for the year. Default: `'past'`, the one for `placedAt` and `countedAt`. */
  direction?: HostDateDirection;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const DAY_MS = 86_400_000;

/** Medio año, en días: la distancia más larga de una fecha a la referencia con `'nearest'`. */
const HALF_YEAR_DAYS = 184;

interface HostDate {
  year?: number;
  month: number;
  day: number;
  time?: string;
}

/**
 * Converts a host date into an ISO string without a time zone: `'YYYY-MM-DD'`, or
 * `'YYYY-MM-DDTHH:mm'` if the text has a time.
 *
 * Formats it recognizes (case-insensitive, without surrounding spaces):
 *
 * - `06SEP` and `06SEP26`, as in segments, ticketing and the received-from line;
 * - `12-21` and `12-21T07:00`, like the `DateTime` of `QueueCountRS`;
 * - `2024-05-15` and `2024-05-15T13:24`, like the `DateTime` of a real queue line.
 *
 * If the text has a year, that one is used (a two-digit year is 2000 or later). If not, the year is
 * resolved against `referenceDate` with the rule in `options.direction`.
 *
 * `referenceDate` is a `'YYYY-MM-DD'` (a time may follow, which is not used) or a `Date`, from
 * which the UTC day is taken. Prefer passing the day in the PCC's calendar: the rule compares days,
 * and with different zones the reference can be one day off.
 *
 * Returns `undefined` if the text does not have a recognized format, if the date does not exist
 * (`2026-02-29`, `31APR`) or if no year satisfies the rule (a `29FEB` without a leap year less than
 * 6 months away, with `'nearest'`). Throws `TypeError` if `referenceDate` is not valid.
 */
export function resolveHostDate(text: string, referenceDate: Date | string, options: ResolveHostDateOptions = {}): string | undefined {
  const reference = referenceDay(referenceDate);
  const direction = options.direction ?? 'past';
  if (direction !== 'past' && direction !== 'nearest') {
    throw new TypeError("sabre-client: direction must be 'past' or 'nearest'");
  }
  if (typeof text !== 'string') return undefined;

  const parsed = parseHostDate(text.trim().toUpperCase());
  if (parsed === undefined) return undefined;

  const year = parsed.year ?? resolveYear(parsed.month, parsed.day, reference, direction);
  if (year === undefined || !isValidDate(year, parsed.month, parsed.day)) return undefined;

  const date = `${pad(year, 4)}-${pad(parsed.month, 2)}-${pad(parsed.day, 2)}`;
  return parsed.time === undefined ? date : `${date}T${parsed.time}`;
}

function parseHostDate(text: string): HostDate | undefined {
  // 06SEP, 06SEP26
  let match = /^(\d{1,2})([A-Z]{3})(\d{2})?$/.exec(text);
  if (match !== null) {
    const month = MONTHS.indexOf(match[2]!) + 1;
    if (month === 0) return undefined;
    return {
      ...(match[3] !== undefined && { year: 2000 + Number(match[3]) }),
      month,
      day: Number(match[1]),
    };
  }

  // 12-21, 12-21T07:00, 2024-05-15, 2024-05-15T13:24
  match = /^(?:(\d{4})-)?(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(text);
  if (match === null) return undefined;
  const [, year, month, day, hours, minutes] = match;
  if (hours !== undefined && (Number(hours) > 23 || Number(minutes) > 59)) return undefined;
  return {
    ...(year !== undefined && { year: Number(year) }),
    month: Number(month),
    day: Number(day),
    ...(hours !== undefined && { time: `${hours}:${minutes}` }),
  };
}

/** Año que cumple la regla, o `undefined` si ninguno de los candidatos la cumple. */
function resolveYear(month: number, day: number, reference: number, direction: HostDateDirection) {
  const year = new Date(reference).getUTCFullYear();

  if (direction === 'past') {
    // Hacia atrás no hay ventana: un 29FEB puede caer hasta 8 años antes (con un 2100 en medio).
    for (let candidate = year; candidate >= year - 8; candidate--) {
      if (isValidDate(candidate, month, day) && dayNumber(candidate, month, day) <= reference) return candidate;
    }
    return undefined;
  }

  let best: { year: number; distance: number } | undefined;
  for (const candidate of [year + 1, year, year - 1]) {
    if (!isValidDate(candidate, month, day)) continue;
    const distance = Math.abs(dayNumber(candidate, month, day) - reference);
    // Los candidatos van del futuro al pasado: con un empate se queda el futuro.
    if (best === undefined || distance < best.distance) best = { year: candidate, distance };
  }
  return best !== undefined && best.distance <= HALF_YEAR_DAYS * DAY_MS ? best.year : undefined;
}

/**
 * El día de `referenceDate`, como milisegundos UTC de su medianoche. Lanza `TypeError` si no es
 * válida. Lo usa también el parser del párrafo, para validarla aunque el párrafo no traiga fechas.
 */
export function referenceDay(referenceDate: Date | string): number {
  if (referenceDate instanceof Date) {
    const time = referenceDate.getTime();
    if (Number.isNaN(time)) throw new TypeError('sabre-client: referenceDate is an invalid Date');
    return time - (((time % DAY_MS) + DAY_MS) % DAY_MS);
  }
  if (typeof referenceDate === 'string') {
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(referenceDate.trim());
    if (match !== null) {
      const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
      if (isValidDate(year, month, day)) return dayNumber(year, month, day);
    }
  }
  throw new TypeError("sabre-client: referenceDate is required, as 'YYYY-MM-DD' or a valid Date");
}

function dayNumber(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getTime();
}

function isValidDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, '0');
}

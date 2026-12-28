// El remark `QUEUE_PLACE` de Get Booking: dónde se colocó el PNR. Ver
// ADR-027 (A4) y
// wiki/entities/booking-management-api.md (Q-090).
import { isInstructionCode } from './instruction-code.js';
import { MAX_QUEUE_NUMBER } from './queue-ref.js';

/** A `QUEUE_PLACE` remark already split into its parts. */
export interface QueuePlaceRemark {
  /** The PCC of the queue, 3 or 4 alphanumeric characters (`'Q1W'`, `'AB12'`). */
  pcc: string;
  /**
   * The date of the placement, `DDMMM` without a year, exactly as it arrived (`'25SEP'`). Resolve
   * the year with `resolveHostDate(date, referenceDate)`.
   */
  date: string;
  /** The queue number, 0 to 511. */
  queue: number;
  /** The PIC (prefatory instruction code), 0 to 191 or 200 to 254. It comes with leading zeros. */
  pic: number;
}

const MONTHS = new Set(['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']);

/**
 * `PCC` + `DDMMM` + cola + `/` + PIC, sin separadores: `Q1W25SEP146/015`. El mes son las tres letras
 * que van antes de la cola, así que un PCC de 4 caracteres que termina en dígito (`AB1205JUL…`) no
 * se confunde con el día.
 */
const REMARK = /^([A-Z0-9]{3,4})(\d{2})([A-Z]{3})(\d{1,3})\/(\d{1,3})$/;

/**
 * Parses the `text` of a `QUEUE_PLACE` remark of Get Booking (`remarks[].type === 'QUEUE_PLACE'`).
 * E.g. `Q1W25SEP146/015` gives `{ pcc: 'Q1W', date: '25SEP', queue: 146, pic: 15 }`.
 *
 * Returns `null` if the text does not have that shape, or if the day is not between 01 and 31, the
 * month between `JAN` and `DEC`, the queue between 0 and 511, or the PIC in 0–191 or 200–254. It
 * does not throw: with a value that is not a string it also returns `null`. It ignores surrounding
 * spaces. Sabre sends the text in uppercase, so a lowercase one gives `null`.
 */
export function parseQueuePlaceRemark(text: string): QueuePlaceRemark | null {
  if (typeof text !== 'string') return null;
  const match = REMARK.exec(text.trim());
  if (match === null) return null;
  const [, pcc, day, month, queueText, picText] = match as unknown as [string, string, string, string, string, string];
  const dayNumber = Number(day);
  if (dayNumber < 1 || dayNumber > 31 || !MONTHS.has(month)) return null;
  const queue = Number(queueText);
  const pic = Number(picText);
  if (queue > MAX_QUEUE_NUMBER || !isInstructionCode(pic)) return null;
  return { pcc, date: `${day}${month}`, queue, pic };
}

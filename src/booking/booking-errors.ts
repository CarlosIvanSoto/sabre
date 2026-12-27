// `errors[]` de la Booking Management API: mismo `Error` del spec en Create, Get y Cancel.
// Ver sabre-wiki/wiki/sdk/manejo-y-mapeo-de-errores.md.
import { SabreBusinessError, SabreWarning } from '../errors/index.js';

const WARNING = 'WARNING';
/** Sabre se quedó sin tiempo: la operación «can be potentially partially completed» (Q-155). */
export const SYSTEM_SLOW_DOWN = 'SYSTEM_SLOW_DOWN';
const DOWNLINE_SERVICE_ERROR = 'DOWNLINE_SERVICE_ERROR';
const UNABLE_TO_VOID_TICKET = 'UNABLE_TO_VOID_TICKET';
/** Sabre dice que no hizo nada, en Cancel Booking y en Void Flight Tickets. */
const NOTHING_DONE = new Set(['NO_ITEMS_CANCELLED', 'NO_TICKETS_VOIDED']);
/** Las únicas categorías de validación que nombra la regla. El catálogo trae otras: van como incierto. */
const VALIDATION = new Set(['BAD_REQUEST', 'RESOURCE_NOT_FOUND']);
/** Avisos que no hablan del void. Cualquier otro puede ser un fallo: Sabre los manda como `WARNING`. */
const HARMLESS_WARNINGS = new Set(['CLOSE_SESSION_WARNING']);

/** Elemento de `errors[]` tal cual lo manda Sabre (`Error` del spec; los avisos comparten forma). */
export interface BookingResponseError {
  /** `BAD_REQUEST`, `APPLICATION_ERROR`, `WARNING`, … */
  category: string;
  /** P. ej. `UNABLE_TO_BOOK_FLIGHTS`. */
  type: string;
  description?: string;
  fieldPath?: string;
  fieldName?: string;
  /** Puede traer datos del request (p. ej. un email): no se copia a los errores del SDK. */
  fieldValue?: string;
}

export function responseErrors(response: { errors?: BookingResponseError[] }): BookingResponseError[] {
  return Array.isArray(response.errors) ? (response.errors.filter(isObject) as BookingResponseError[]) : [];
}

export function isWarning(item: BookingResponseError): boolean {
  return typeof item.category === 'string' && item.category.toUpperCase() === WARNING;
}

export function toWarning(service: string, item: BookingResponseError, description = item.description): SabreWarning {
  return new SabreWarning(messageOf(service, item, description), { service, code: codeOf(item), raw: item });
}

export interface BusinessErrorAttachments {
  warnings?: SabreWarning[];
  errors?: SabreBusinessError[];
  retryable?: boolean;
}

export function toBusinessError(
  service: string,
  item: BookingResponseError,
  { warnings = [], errors = [], retryable = false }: BusinessErrorAttachments = {},
): SabreBusinessError {
  return new SabreBusinessError(messageOf(service, item), {
    service,
    code: codeOf(item),
    raw: item,
    warnings,
    errors,
    retryable,
  });
}

export function codeOf(item: BookingResponseError): string {
  return typeof item.type === 'string' && item.type !== '' ? item.type : String(item.category);
}

/** Sin `fieldValue`, que puede traer datos del pasajero; queda en `raw`. */
function messageOf(service: string, item: BookingResponseError, text = item.description): string {
  const where = typeof item.fieldPath === 'string' && item.fieldPath !== '' ? ` en ${item.fieldPath}` : '';
  const description = typeof text === 'string' && text !== '' ? `: ${text}` : '';
  return `${service}: ${String(item.category)} ${codeOf(item)}${where}${description}`;
}

export function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** `NO_ITEMS_CANCELLED` o `NO_TICKETS_VOIDED`, en cualquier categoría. */
export function isNothingDone(item: BookingResponseError): boolean {
  return NOTHING_DONE.has(item.type);
}

/**
 * Si un void trae algo que no se entiende: un elemento de `errors` que no es un objeto o no tiene
 * `type` ni `category`, o un `voidedTickets` que no es una lista de números. `responseErrors` y la
 * lectura de los anulados lo descartan, así que hay que mirarlo aparte, sobre la respuesta cruda.
 * @internal
 */
export function hasUnreadableVoid({ errors, voidedTickets }: { errors?: unknown; voidedTickets?: unknown }): boolean {
  if (Array.isArray(errors) && !errors.every((item) => isObject(item) && (nonEmpty(item.type) || nonEmpty(item.category)))) return true;
  return voidedTickets != null && !(Array.isArray(voidedTickets) && voidedTickets.every(nonEmpty));
}

/**
 * Qué significa un 200 **sin `voidedTickets`** de un void (ADR-031, «Qué cuenta como rechazo en el
 * void», Q-155). Vale para Cancel Booking con `VOID` y para Void Flight Tickets. Es `'rejected'`
 * (`SabreBusinessError`) solo si no trae `SYSTEM_SLOW_DOWN` ni nada ilegible (`unreadable`, de
 * `hasUnreadableVoid`) y además:
 *
 * 1. Sabre dice que no hizo nada (`isNothingDone`), o
 * 2. todos los errores son de validación (`BAD_REQUEST` o `RESOURCE_NOT_FOUND`). Los avisos también
 *    cuentan, y no son de validación: con `ALLOW_PARTIAL_CANCEL` los fallos llegan así. Solo se
 *    descartan los de `HARMLESS_WARNINGS`. O bien
 * 3. es `UNABLE_TO_VOID_TICKET` y se pidió un solo boleto por número (`singleTicket`). Cuenta
 *    también como aviso, que es como llega con `ALLOW_PARTIAL_CANCEL`.
 *
 * Si no, devuelve la `reason` del incierto. `END_TRANSACTION_PROBLEM` e `INTERNAL_SERVER_TIMEOUT`
 * tienen la suya y van antes: los mira quien llama.
 * @internal
 */
export function voidFailureOutcome(
  items: readonly BookingResponseError[],
  { singleTicket = false, unreadable = false }: { singleTicket?: boolean; unreadable?: boolean } = {},
): 'rejected' | 'DOWNLINE_SERVICE_ERROR' | 'UNPARSEABLE' {
  if (items.some((item) => item.type === SYSTEM_SLOW_DOWN)) return 'UNPARSEABLE';
  if (!unreadable && items.some(isNothingDone)) return 'rejected';
  const failures = items.filter((item) => !(isWarning(item) && HARMLESS_WARNINGS.has(item.type)));
  const rejects = (item: BookingResponseError) =>
    item.type === UNABLE_TO_VOID_TICKET ? singleTicket : typeof item.category === 'string' && VALIDATION.has(item.category.toUpperCase());
  if (!unreadable && failures.length > 0 && failures.every(rejects)) return 'rejected';
  return items.some((item) => item.type === DOWNLINE_SERVICE_ERROR) ? 'DOWNLINE_SERVICE_ERROR' : 'UNPARSEABLE';
}

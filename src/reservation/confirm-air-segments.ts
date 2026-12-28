// `session.reservation.confirmAirSegments` (ADR-034, #268): pasa a `HK` los segmentos `TK` de un
// cambio de horario con `UpdateReservationRQ` `CONFIRM-ALL`, después de releer el PNR y comprobar
// que los `TK` son los que el consumidor espera. Ver ADR-034.
import { respondedAtField } from '../http/soap-transport.js';
import {
  AirSegmentUpdate,
  type AirSegmentUpdateContext,
  type AirSegmentUpdateOptions,
  unexpectedChange,
  validateCommon,
  validateIds,
  withPreviousStatus,
} from './air-segment-update.js';
import {
  CONFIRM_ALL_ITEM,
  type ReservationAirSegment,
  type ReservationUpdateWarning,
  SabreReservationUpdateError,
  UPDATE_RESERVATION_SERVICE,
} from './stl-reservation.js';

export const CONFIRM_AIR_SEGMENTS_OPERATION = 'reservation.confirmAirSegments';

export interface ConfirmAirSegmentsRequest {
  /** The PNR locator: 6 uppercase alphanumeric characters. */
  locator: string;
  /** The `ReceivedFrom` of the transaction (the host's `6`): who made the change. Required. */
  receivedFrom: string;
  /**
   * The ids (`ReservationAirSegment.id`) of the `TK` segments that the consumer expects to confirm,
   * in any order. If the `TK` segments of the PNR are not exactly these, nothing is written and it
   * throws `SabreReservationUpdateError` with `reason: 'SEGMENTS_CHANGED'`.
   */
  expectedSegmentIds: readonly string[];
}

export interface ConfirmAirSegmentsOptions extends AirSegmentUpdateOptions {}

export interface ConfirmAirSegmentsResult {
  /** `'confirmed'`: `CONFIRM-ALL` was sent. `'noop'`: the PNR had no `TK` and nothing was written. */
  status: 'confirmed' | 'noop';
  locator: string;
  /**
   * The air segments of the PNR after the change (`RetrievePNR`), with their `previousStatus` from
   * the previous read. With `'noop'`, those of the previous read.
   */
  segments: ReservationAirSegment[];
  /**
   * The ids of the segments whose `status` changed. Empty with `'noop'`. If it has any other than
   * the `expectedSegmentIds` (a `KK` that became `HK`, for example), there is an
   * `UNEXPECTED_CHANGE`.
   */
  changed: string[];
  /**
   * `NOT_APPLIED` if an expected segment did not end up in `HK`, `UNEXPECTED_CHANGE` if `changed`
   * has segments that were not expected, and Sabre's `Warnings`.
   */
  warnings: ReservationUpdateWarning[];
  /** `eb:Timestamp` of Sabre's last response, in ISO 8601 UTC. Missing if Sabre does not send it. */
  respondedAt?: string;
}

/** @internal Lo que la operación necesita de la sesión. */
export type ConfirmAirSegmentsContext = AirSegmentUpdateContext;

export function validateConfirmAirSegmentsRequest(request: ConfirmAirSegmentsRequest, options: ConfirmAirSegmentsOptions): string[] {
  validateCommon(CONFIRM_AIR_SEGMENTS_OPERATION, request, options);
  return validateIds(CONFIRM_AIR_SEGMENTS_OPERATION, 'expectedSegmentIds', request.expectedSegmentIds);
}

export async function confirmAirSegments(
  context: ConfirmAirSegmentsContext,
  request: ConfirmAirSegmentsRequest,
  options: ConfirmAirSegmentsOptions = {},
): Promise<ConfirmAirSegmentsResult> {
  const expected = validateConfirmAirSegmentsRequest(request, options);
  const { locator, receivedFrom } = request;
  const update = new AirSegmentUpdate(context, CONFIRM_AIR_SEGMENTS_OPERATION, locator, options);

  // 1. Lectura `Stateful`.
  const before = await update.read();

  // 2. Chequeo local, sin escribir.
  const tk = before.segments.filter((segment) => segment.status === 'TK').map((segment) => segment.id);
  if (tk.length === 0) {
    return {
      status: 'noop',
      locator,
      segments: before.segments.map((segment) => ({ ...segment, previousStatus: segment.status })),
      changed: [],
      warnings: before.warnings,
      ...respondedAtField(before.response.raw),
    };
  }
  if (!sameIds(tk, expected)) {
    throw new SabreReservationUpdateError(
      `${UPDATE_RESERVATION_SERVICE}: the TK segments of the PNR (${tk.join(', ')}) are not the expected ones (${expected.join(', ')}); nothing was written`,
      { reason: 'SEGMENTS_CHANGED', code: 'SEGMENTS_CHANGED', raw: before.response.raw, expectedSegments: expected, actualSegments: tk },
    );
  }

  // 3. Escritura: `CONFIRM-ALL` con el ET en la misma llamada, sin ningún reintento.
  const { response, after } = await update.write([CONFIRM_ALL_ITEM], receivedFrom);

  // 4. Resultado: `CONFIRM-ALL` no trae `Results`, así que lo que cambió sale de comparar.
  const segments = withPreviousStatus(before.segments, after.segments);
  const changed = segments.filter((segment) => segment.previousStatus !== segment.status).map((segment) => segment.id);
  const now = new Map(segments.map((segment) => [segment.id, segment.status]));
  const notApplied = expected.filter((id) => now.get(id) !== 'HK');
  const warnings: ReservationUpdateWarning[] = [...before.warnings, ...after.warnings];
  if (notApplied.length > 0) {
    warnings.push({
      code: 'NOT_APPLIED',
      message: `Sabre answered Success, but ${notApplied.map((id) => `${id} (${now.get(id) ?? 'no longer there'})`).join(', ')} did not end up in HK`,
      segmentIds: notApplied,
    });
  }
  const unexpected = unexpectedChange(changed, expected, (id) => now.get(id));
  if (unexpected !== undefined) warnings.push(unexpected);
  return { status: 'confirmed', locator, segments, changed, warnings, ...respondedAtField(response.raw) };
}

function sameIds(actual: readonly string[], expected: readonly string[]): boolean {
  const set = new Set(actual);
  return set.size === expected.length && expected.every((id) => set.has(id));
}

// `session.reservation.removeAirSegments` (ADR-034, #269): borra del PNR los segmentos viejos de un
// cambio de horario (`UN`/`HX`) que elige el consumidor, con un `ProductUpdate op="D"` por segmento
// en un solo `UpdateReservationRQ`, después de releer el PNR y comprobar que cada segmento existe y
// está en un estado permitido. Ver ADR-034.
import { respondedAtField } from '../http/soap-transport.js';
import { DEFAULT_REMOVABLE_STATUSES } from './constants.js';
import {
  AirSegmentUpdate,
  type AirSegmentUpdateContext,
  type AirSegmentUpdateOptions,
  invalid,
  unexpectedChange,
  validateCommon,
  validateIds,
  withPreviousStatus,
} from './air-segment-update.js';
import {
  deleteSegmentItem,
  type ReservationAirSegment,
  type ReservationUpdateWarning,
  SabreReservationUpdateError,
  UPDATE_RESERVATION_SERVICE,
} from './stl-reservation.js';

export const REMOVE_AIR_SEGMENTS_OPERATION = 'reservation.removeAirSegments';

export interface RemoveAirSegmentsRequest {
  /** The PNR locator: 6 uppercase alphanumeric characters. */
  locator: string;
  /** The `ReceivedFrom` of the transaction (the host's `6`): who made the change. Required. */
  receivedFrom: string;
  /**
   * The ids (`ReservationAirSegment.id`) of the segments to delete: one or more, in any order. If
   * any of them is not in the PNR or its status is not in `allowedStatuses`, none is deleted.
   */
  segmentIds: readonly string[];
  /**
   * The `ActionCode` values that can be deleted. Default: `['UN', 'HX']`
   * (`DEFAULT_REMOVABLE_STATUSES`): `HK` is never in the default. It replaces the default, it does
   * not extend it: to delete an `HK` too, `['UN', 'HX', 'HK']`.
   */
  allowedStatuses?: readonly string[];
}

export interface RemoveAirSegmentsOptions extends AirSegmentUpdateOptions {}

export interface RemoveAirSegmentsResult {
  /** `'removed'`: the Update was sent and Sabre answered `Success`. */
  status: 'removed';
  locator: string;
  /**
   * The air segments left in the PNR after the change (`RetrievePNR`), with their `previousStatus`
   * from the previous read. The deleted ones are no longer there.
   */
  segments: ReservationAirSegment[];
  /**
   * The ids of the segments of the previous read that are no longer in the PNR or changed status,
   * in PNR order. If Sabre did the removal right, they are the `segmentIds`; if it has any others,
   * there is an `UNEXPECTED_CHANGE`.
   */
  changed: string[];
  /**
   * `NOT_APPLIED` if a requested segment is still in the PNR or its `UpdateResult` is not
   * `SUCCESS`; `UNEXPECTED_CHANGE` if `changed` has segments that were not requested (a married
   * segment that the airline cancelled along with the requested one, for example); and Sabre's
   * `Warnings`.
   */
  warnings: ReservationUpdateWarning[];
  /** `eb:Timestamp` of Sabre's last response, in ISO 8601 UTC. Missing if Sabre does not send it. */
  respondedAt?: string;
}

/** @internal Lo que la operación necesita de la sesión. */
export type RemoveAirSegmentsContext = AirSegmentUpdateContext;

/** Valida sin red; devuelve los `segmentIds` y los `allowedStatuses` normalizados. */
export function validateRemoveAirSegmentsRequest(
  request: RemoveAirSegmentsRequest,
  options: RemoveAirSegmentsOptions,
): { segmentIds: string[]; allowedStatuses: string[] } {
  validateCommon(REMOVE_AIR_SEGMENTS_OPERATION, request, options);
  const segmentIds = validateIds(REMOVE_AIR_SEGMENTS_OPERATION, 'segmentIds', request.segmentIds);
  const statuses = request.allowedStatuses as unknown;
  if (statuses === undefined) return { segmentIds, allowedStatuses: [...DEFAULT_REMOVABLE_STATUSES] };
  if (!Array.isArray(statuses) || statuses.length === 0) invalid(REMOVE_AIR_SEGMENTS_OPERATION, 'needs allowedStatuses with at least one status, or nothing');
  for (const status of statuses as unknown[]) {
    if (typeof status !== 'string' || status.trim() === '') invalid(REMOVE_AIR_SEGMENTS_OPERATION, 'needs non-empty statuses in allowedStatuses');
  }
  return { segmentIds, allowedStatuses: [...new Set((statuses as string[]).map((status) => status.trim().toUpperCase()))] };
}

/**
 * El chequeo local de ADR-034, sin red: cada segmento pedido existe en `segments`, su
 * `productId` es igual a su `id` (lo que borra `ProductUpdate op="D"` es el `Product@id`: Q-140)
 * y su estado está en `allowedStatuses`. Si no, lanza `SabreReservationUpdateError` con `reason`
 * `SEGMENT_NOT_FOUND`, `SEGMENT_ID_MISMATCH` o `SEGMENT_STATUS_NOT_ALLOWED`, en ese orden de
 * precedencia; `actualSegments` trae los ids pedidos que no pasaron y `expectedSegments` todos los
 * `segmentIds`. `raw` es la respuesta de la lectura, si la hay.
 */
export function checkRemovableSegments(
  segments: readonly ReservationAirSegment[],
  segmentIds: readonly string[],
  allowedStatuses: readonly string[],
  raw?: unknown,
): void {
  const byId = new Map(segments.map((segment) => [segment.id, segment]));
  const missing = segmentIds.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    throw new SabreReservationUpdateError(`${UPDATE_RESERVATION_SERVICE}: the PNR does not have the air segments ${missing.join(', ')}; nothing was written`, {
      reason: 'SEGMENT_NOT_FOUND',
      code: 'SEGMENT_NOT_FOUND',
      raw,
      expectedSegments: segmentIds,
      actualSegments: missing,
    });
  }
  const mismatched = segmentIds.filter((id) => byId.get(id)?.productId !== id);
  if (mismatched.length > 0) {
    throw new SabreReservationUpdateError(
      `${UPDATE_RESERVATION_SERVICE}: ${mismatched.map((id) => `${id} (Product@id ${byId.get(id)?.productId ?? 'missing'})`).join(', ')} does not have a Product@id equal to its Air@id; nothing was written`,
      { reason: 'SEGMENT_ID_MISMATCH', code: 'SEGMENT_ID_MISMATCH', raw, expectedSegments: segmentIds, actualSegments: mismatched },
    );
  }
  const allowed = new Set(allowedStatuses);
  const blocked = segmentIds.filter((id) => !allowed.has(byId.get(id)?.status ?? ''));
  if (blocked.length > 0) {
    throw new SabreReservationUpdateError(
      `${UPDATE_RESERVATION_SERVICE}: ${blocked.map((id) => `${id} (${byId.get(id)?.status})`).join(', ')} not in allowedStatuses (${allowedStatuses.join(', ')}); nothing was written`,
      { reason: 'SEGMENT_STATUS_NOT_ALLOWED', code: 'SEGMENT_STATUS_NOT_ALLOWED', raw, expectedSegments: segmentIds, actualSegments: blocked },
    );
  }
}

export async function removeAirSegments(
  context: RemoveAirSegmentsContext,
  request: RemoveAirSegmentsRequest,
  options: RemoveAirSegmentsOptions = {},
): Promise<RemoveAirSegmentsResult> {
  const { segmentIds, allowedStatuses } = validateRemoveAirSegmentsRequest(request, options);
  const { locator, receivedFrom } = request;
  const update = new AirSegmentUpdate(context, REMOVE_AIR_SEGMENTS_OPERATION, locator, options);

  // 1. Lectura `Stateful`.
  const before = await update.read();

  // 2. Chequeo local, sin escribir.
  checkRemovableSegments(before.segments, segmentIds, allowedStatuses, before.response.raw);

  // 3. Escritura: un `ProductUpdate op="D"` por segmento, con el ET en la misma llamada.
  const { response, after } = await update.write(segmentIds.map(deleteSegmentItem), receivedFrom, segmentIds);

  // 4. Resultado: lo que cambió sale de comparar, como en `confirmAirSegments`.
  const segments = withPreviousStatus(before.segments, after.segments);
  const now = new Map(segments.map((segment) => [segment.id, segment.status]));
  const changed = before.segments.filter((segment) => now.get(segment.id) !== segment.status).map((segment) => segment.id);
  // El `UpdateResult` de cada baja va por `UpdateId`, que es la posición en `segmentIds` (desde 1).
  // Uno distinto de `SUCCESS` cuenta como no aplicado aunque el segmento ya no esté en el PNR.
  const failedResult = new Map<string, string>();
  for (const result of after.updateResults) {
    const id = segmentIds[Number(result.updateId) - 1];
    if (id !== undefined && result.status !== 'SUCCESS') failedResult.set(id, result.status ?? 'no Status');
  }
  const notApplied = segmentIds.filter((id) => now.has(id) || failedResult.has(id));
  const warnings: ReservationUpdateWarning[] = [...before.warnings, ...after.warnings];
  if (notApplied.length > 0) {
    const detail = (id: string) =>
      [now.has(id) ? `still in the PNR in ${now.get(id)}` : undefined, failedResult.has(id) ? `UpdateResult ${failedResult.get(id)}` : undefined]
        .filter(Boolean)
        .join(', ');
    warnings.push({
      code: 'NOT_APPLIED',
      message: `Sabre answered Success, but the removal was not applied to ${notApplied.map((id) => `${id} (${detail(id)})`).join(', ')}`,
      segmentIds: notApplied,
    });
  }
  const unexpected = unexpectedChange(changed, segmentIds, (id) => now.get(id));
  if (unexpected !== undefined) warnings.push(unexpected);
  return { status: 'removed', locator, segments, changed, warnings, ...respondedAtField(response.raw) };
}

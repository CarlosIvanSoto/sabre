// La reserva dentro de una sesión SOAP: el historial (B1 de ADR-027) y la búsqueda por fecha de
// modificación (ADR-033), y la confirmación de un cambio de horario y la baja de los segmentos
// viejos (ADR-034).
import type { SoapResponse } from '../http/soap-transport.js';
import type { EventLogger } from '../logging/logger.js';
import type { SessionRequest } from '../session/session.js';
import { type ConfirmAirSegmentsOptions, type ConfirmAirSegmentsRequest, type ConfirmAirSegmentsResult, confirmAirSegments } from './confirm-air-segments.js';
import { type RemoveAirSegmentsOptions, type RemoveAirSegmentsRequest, type RemoveAirSegmentsResult, removeAirSegments } from './remove-air-segments.js';
import {
  isRecordLocator,
  parseReservationHistoryResponse,
  type ReservationHistoryOptions,
  type ReservationHistoryResponse,
  reservationHistoryRequest,
} from './reservation-history.js';
import {
  parseSearchByUpdateDateResponse,
  resolveSearchByUpdateDateRequest,
  type SearchByUpdateDateOptions,
  type SearchByUpdateDateRequest,
  type SearchByUpdateDateResult,
  searchByUpdateDateRequest,
} from './search-by-update-date.js';

/** @internal Lo que `SessionReservation` necesita de la sesión. */
export interface ReservationContext {
  send(request: SessionRequest): Promise<SoapResponse>;
  log?: EventLogger;
}

export class SessionReservation {
  readonly #context: ReservationContext;

  /** @internal Lo construye `SabreSession`. */
  constructor(context: ReservationContext) {
    this.#context = context;
  }

  /**
   * Get Itinerary History (`TravelItineraryHistoryLLSRQ` 2.4.0, the host's `*H`): the history of
   * the PNR, one entry per transaction. Each one has who signed it, when and from which PCC, and
   * the items it changed with their `action`: the flight segments with their status at that moment,
   * and SSR, ticketing, phones, names and emails as text in `generalInfo`. What is not typed is in
   * the raw response (`onRawResponse`). **It carries passenger data.**
   *
   * The history does not record queue placements, neither the system's nor a manual `place` (CERT,
   * 2026-11-06): for those, use `queue.list`/`access` or the `QUEUE_PLACE` remarks of Get Booking.
   *
   * **Inside a queue, Sabre rejects it** for another PNR (CERT, 2026-11-06): it throws
   * `SabreBusinessError` with `NAK6 -NOT ALLOWED- FINISH OR IGNORE OTHER ACTIVITY`. The PNR in the
   * AAA does not change, `queue.state` stays `'inside'` and the run continues with `ignore`. Prefer
   * calling it outside a queue.
   *
   * It is a read: it is retried on transient failures. A `locator` that is not 6 uppercase
   * alphanumeric characters throws `TypeError` without reaching the network. A PNR that does not
   * exist comes as `SabreBusinessError` (`service: 'itineraryHistory'`).
   */
  async history(locator: string, options: ReservationHistoryOptions = {}): Promise<ReservationHistoryResponse> {
    if (!isRecordLocator(locator)) {
      throw new TypeError('sabre-client: reservation.history needs a locator of 6 uppercase alphanumeric characters');
    }
    const response = await this.#context.send(reservationHistoryRequest(locator, options));
    return parseReservationHistoryResponse(response);
  }
  /**
   * Search For Itineraries by update date (`Trip_SearchRQ` 4.5.0, `TripSearchTN` view): the
   * locators of the PNRs of the `pcc` that changed in the window `[from, to]`. Creation, a remark,
   * ticket issuance and cancellation count as a change. It only returns locators: to know what
   * changed, read each one again (`getBooking`).
   *
   * - **Local time.** Sabre reads `UpdateDate@After`/`@Before` in local time, without a zone. The
   *   SDK converts `from` and `to` (instants) to the local time of `timeZone` with `Intl`, which
   *   also resolves the repeated or nonexistent hour of a daylight saving change (Mexico has had no
   *   daylight saving time since 2022). It is still untested whether the time is the PCC's or the
   *   Sabre host's (US Central): from March to November they differ by 1 h. If
   *   `sabreLocalOffsetMinutes` does not match the offset of `timeZone`, `warnings` has
   *   `TIMEZONE_MISMATCH`.
   * - **Overlapping windows.** Each run should overlap the previous one, by at least 1 h until the
   *   zone is confirmed, and deduplicate by locator: it is also unknown whether `After` and
   *   `Before` include the boundary, and how long a change takes to appear in production (in CERT,
   *   less than 2 min). The cutoff of the next run is `respondedAt` minus the overlap, not
   *   `respondedAt` alone. `from` and `to` are sent to the second.
   * - **Too many results.** A synchronous search returns at most `maxItems` PNRs (up to 800; 500
   *   according to the change log), without pages. If there are more, Sabre does not truncate: it
   *   answers `200206` without a list and the SDK throws `SabreTripSearchError` with
   *   `reason: 'TOO_MANY_RESULTS'` (CERT, 2026-11-16). Split the window and request again.
   *   `status: 'truncated'` covers the `200006` warning and the counters that the guide describes,
   *   which have not been seen in Sabre.
   * - **`anyBranch`** is `true` by default: with `false` only the PNRs created by the `pcc` are
   *   returned.
   * - A cancelled PNR is still returned with `searchType: 'ACTIVE'` (CERT, 2026-11-16).
   * - `reservations[].updatedAt` does not come with `TripSearchTN`.
   * - Sabre cuts the search off at 20 s. The SDK's timeout (80 s per attempt) does not cut it off
   *   earlier: if you pass a `signal` or `timeoutInMs`, make it longer than 20 s.
   *
   * It is a read: it never sends `ResultAction` (it could place the PNRs on a queue) and it is
   * retried on transport failures, not on business errors. An `Errors/Error` from Sabre throws
   * `SabreTripSearchError` (a `SabreBusinessError` with `service: 'tripSearch'` and `reason`:
   * `NO_PRIMARY_CRITERIA`, `CRITERIA_TOO_WEAK`, `TOO_MANY_RESULTS`, `SEARCH_TIMEOUT`,
   * `PCC_NOT_ACCESSIBLE` or `UNKNOWN`). A request with the wrong shape, without `timeZone` or with
   * a string without a zone throws `TypeError` without reaching the network. The raw response comes
   * through `onRawResponse`.
   */
  async searchByUpdateDate(request: SearchByUpdateDateRequest, options: SearchByUpdateDateOptions = {}): Promise<SearchByUpdateDateResult> {
    const resolved = resolveSearchByUpdateDateRequest(request);
    const response = await this.#context.send(searchByUpdateDateRequest(resolved, options));
    return parseSearchByUpdateDateResponse(response, resolved);
  }

  /**
   * Confirms a schedule change (ADR-034): moves the `TK` segments of the PNR to `HK` with
   * `UpdateReservationRQ` `CONFIRM-ALL`, with the End Transaction in the same call.
   *
   * 1. Reads the PNR again with `GetReservationRQ` `Stateful`.
   * 2. Without any `TK`, returns `status: 'noop'` without writing. If the `TK` segments are not
   *    exactly `expectedSegmentIds`, throws `SabreReservationUpdateError` with
   *    `reason: 'SEGMENTS_CHANGED'` without writing.
   * 3. Sends `CONFIRM-ALL` and compares the PNR in the response with the one that was read:
   *    `changed` has the segments that changed status and `warnings` has `NOT_APPLIED` if an
   *    expected one did not end up in `HK`, and `UNEXPECTED_CHANGE` if `changed` has one that was
   *    not expected (a `KK`, e.g.).
   *
   * - **`CONFIRM-ALL` confirms every `TK` in the PNR**, not only the expected ones: hence the check
   *   in step 2. Sabre does not confirm a single one by id.
   * - **Open:** whether `CONFIRM-ALL` also touches the `KK` segments, and how the STL segment id
   *   (`segments[].id`) relates to the `itemId` of `booking.get`. The ids in `expectedSegmentIds`
   *   are the STL ones: they come from `segments` or from a previous read.
   * - **The Update is never retried**: a single `UpdateReservationRQ` is sent, even on
   *   `PREVIOUS ENTRY ACTIVE`.
   * - An error from Sabre (`Errors/Error` or `stl:ApplicationResults/Error`) throws
   *   `SabreReservationUpdateError` (`reason: 'SABRE_ERROR'`, with Sabre's `code` and text): it was
   *   not written. In the Update it comes after an `IgnoreTransaction`.
   * - What may have reached Sabre without a clear response throws `SabreUncertainOutcomeError`
   *   (`operation: 'reservation.confirmAirSegments'`, `confirmationId`: the locator; `reason`:
   *   `TRANSPORT` (also a cutoff while reading the response), `GATEWAY_5XX` (any SOAP fault or a
   *   5xx), `UNPARSEABLE`, `ABORTED`, `END_TRANSACTION_PROBLEM`, `PREVIOUS_ENTRY_ACTIVE` or
   *   `PARTIALLY_APPLIED`: `Errors` with some `UpdateResult` `SUCCESS`), without
   *   `IgnoreTransaction`. **Close the session and read the PNR again in a new one before
   *   retrying**: the change may still be pending in the AAA of this session, and a later End
   *   Transaction in it could commit it.
   * - `USG_*_BUSY` and a session error come as is: Sabre did not process the Update.
   * - A request with the wrong shape or a `retry.maxRetries` other than 0 throws `TypeError`
   *   without reaching the network.
   *
   * `onRawResponse` and `onRawRequest` are called once for each call to Sabre: the read, the Update
   * and, if needed, the `IgnoreTransaction` (the first two carry PII).
   */
  confirmAirSegments(request: ConfirmAirSegmentsRequest, options: ConfirmAirSegmentsOptions = {}): Promise<ConfirmAirSegmentsResult> {
    return confirmAirSegments(this.#context, request, options);
  }

  /**
   * Deletes air segments from the PNR (ADR-034): the old flights of a schedule change (`UN`, `HX`)
   * that the consumer chooses, with one `ProductUpdate op="D"` per segment in a single
   * `UpdateReservationRQ`, with the End Transaction in the same call.
   *
   * 1. Reads the PNR again with `GetReservationRQ` `Stateful`.
   * 2. Checks each of the `segmentIds` and throws `SabreReservationUpdateError`, without writing
   *    anything (not the others either), with the first `reason` that applies: `SEGMENT_NOT_FOUND`
   *    (it is not in the PNR), `SEGMENT_ID_MISMATCH` (its `Product@id`, which is what `op="D"`
   *    deletes, is missing or is not its `Air@id`) or `SEGMENT_STATUS_NOT_ALLOWED` (its status is
   *    not in `allowedStatuses`).
   * 3. Sends the removal and compares the PNR in the response with the one that was read:
   *    `segments` has the ones that are left, `changed` the ones that are no longer there (or
   *    changed status). `warnings` has `NOT_APPLIED` if a requested one is still in the PNR or its
   *    `UpdateResult` is not `SUCCESS` (it can also be in `changed` if the `UpdateResult`
   *    contradicts the PNR), and `UNEXPECTED_CHANGE` if `changed` has one that was not requested (a
   *    married segment, e.g.).
   *
   * - **`allowedStatuses` is `['UN', 'HX']` by default**: an `HK` is never deleted with the
   *   default. Passing the list replaces it: to delete an `HK`, include it.
   * - **Deleting `UN` segments also removed `TKNE` SSRs and `TicketingRequest` items:** this is
   *   what was observed in production. Along with the segments, the PNR lost the `TKNE` SSRs linked
   *   to them and their `TicketingRequest` items. `changed` and `warnings` do not say so: they only
   *   compare air segments.
   * - **Tested in production with `UN`; untested with `HX`:** the official example of `op="D"`
   *   deletes an `HK`, and that it deletes an `HX` the same way is an assumption. The ids in
   *   `segmentIds` are the STL ones (`segments[].id`), not the `itemId` of `booking.get`. The
   *   `Product@id` check in step 2 prevents deleting another segment if the two ids do not match.
   * - **Partial removal:** if Sabre answers `Errors` with evidence that some removal was applied
   *   (an `UpdateResult` `SUCCESS`, or a requested segment that is no longer in a `Reservation`
   *   with air segments), it throws `SabreUncertainOutcomeError` with
   *   `reason: 'PARTIALLY_APPLIED'`, without `IgnoreTransaction`.
   * - **The Update is never retried**: a single `UpdateReservationRQ` is sent, even on
   *   `PREVIOUS ENTRY ACTIVE`.
   * - An error from Sabre (`Errors/Error` or `stl:ApplicationResults/Error`, e.g. `700432`, the
   *   airline does not allow cancelling) throws `SabreReservationUpdateError`
   *   (`reason: 'SABRE_ERROR'`, with Sabre's `code` and text): it was not written. In the Update it
   *   comes after an `IgnoreTransaction`.
   * - What may have reached Sabre without a clear response throws `SabreUncertainOutcomeError`
   *   (`operation: 'reservation.removeAirSegments'`, `confirmationId`: the locator; `reason`:
   *   `TRANSPORT` (also a cutoff while reading the response), `GATEWAY_5XX` (any SOAP fault or a
   *   5xx), `UNPARSEABLE`, `ABORTED`, `END_TRANSACTION_PROBLEM`, `PREVIOUS_ENTRY_ACTIVE` or
   *   `PARTIALLY_APPLIED`), without `IgnoreTransaction`. **Close the session and read the PNR again
   *   in a new one before retrying**: the change may still be pending in the AAA of this session,
   *   and a later End Transaction in it could commit it.
   * - `USG_*_BUSY` and a session error come as is: Sabre did not process the Update.
   * - A request with the wrong shape or a `retry.maxRetries` other than 0 throws `TypeError`
   *   without reaching the network.
   *
   * `onRawResponse` and `onRawRequest` are called once for each call to Sabre: the read, the Update
   * and, if needed, the `IgnoreTransaction` (the first two carry PII).
   */
  removeAirSegments(request: RemoveAirSegmentsRequest, options: RemoveAirSegmentsOptions = {}): Promise<RemoveAirSegmentsResult> {
    return removeAirSegments(this.#context, request, options);
  }
}

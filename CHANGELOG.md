# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `unpricedInformation[]` in each itinerary of `air.bargainFinderMax` and `air.revalidateItinerary`:
  the entries of Sabre's `pricingInformation[]` that came without `fare`, with the reason in `soldOut`
  and the brand in `soldOut.soldOutLegs[].brandCode`. It is absent if every entry has a fare. If the
  response does not describe a leg or schedule of `soldOut`, the entry keeps the brand and the rest of
  its data without it, instead of failing the call. Its types are `UnpricedInformation`, `SoldOut`,
  `SoldOutLeg` and `SoldOutSchedule`. (#350)

### Fixed

- `air.bargainFinderMax` no longer fails with `TypeError: Cannot destructure property
  'validatingCarriers'` when a brand has no fare, which is common when asking for several brands
  (`MultipleBrandedFares`). Before, that lost every itinerary of the response. Now
  `pricingInformation[]` has only the entries with `fare`, so its type does not change, and the others
  are in `unpricedInformation[]`. (#350)

## [0.11.0] - 2026-12-27

The breaking changes known before `1.0.0` go in this version: a default timeout of 80 s per HTTP
attempt, a reviewed list of exports, and the SDK's messages in English. Everything that can break
your code is under **BREAKING**, and
[Upgrading from 0.10](README.md#upgrading-from-010) says what to do in each case. The
`sabre-client/testing` fake now covers the whole flow, from the search to the void, and small
utilities no longer pull the whole SDK into a browser bundle. It is published under the `next`
dist-tag first, and `0.9.3` stays on `latest`: if you come from `0.9.3`, the entries of `0.10.0`
marked **Behavior change** apply to you too.

### BREAKING

- **BREAKING**: 11 exports of `sabre-client` that no public function takes or returns, or that are
  internal values, are removed, and one is renamed. Only the names change: every method behaves as
  before. (#322)

  | Before | Use instead |
  | --- | --- |
  | `Ref` | `DescriptorRef` (renamed) |
  | `RawFulfillTicketsResponse` | `FulfillTicketsResponse`, what `tickets.fulfill` returns. To parse the `body` of `onRawResponse`, declare your own type |
  | `RawVoidTicketsResponse` | `VoidTicketsResponse`, what `tickets.void` returns. Same for the raw `body` |
  | `RawSeatAvailabilityRs` | `GetSeatsResponse`, what `air.getSeats` returns. Same for the raw `body` |
  | `BookingResponseError`, `CreateBookingResponseError` | `SabreBusinessError` for errors and `SabreWarning` for warnings. For the raw `body`, your own type |
  | `SeatAvailabilityIssue` | `SabreBusinessError` for errors and `SabreWarning` for warnings. For the raw `body`, your own type |
  | `PricedSeat` | No replacement: internal data of `buildBookingFlightDetails` |
  | `UPDATE_RESERVATION_SERVICE` | The literal `'updateReservation'` |
  | `CONFIRM_AIR_SEGMENTS_OPERATION` | The literal `'reservation.confirmAirSegments'` |
  | `REMOVE_AIR_SEGMENTS_OPERATION` | The literal `'reservation.removeAirSegments'` |
  | `TRIP_SEARCH_MAX_ITEMS` | Leave out `maxItems` to ask for the maximum (`800` today) |

- **BREAKING**: the values that `leaks()` returns (`AnonymizerLeak`, in `sabre-client/anonymize` and
  `sabre-client/testing`) are now in English. Code that compares them has to change; code that only
  checks that the list is empty does not. (#335)

  | Before | Now |
  | --- | --- |
  | `'secreto'` | `'secret'` |
  | `'localizador'` | `'locator'` |
  | `'nombre'` | `'name'` |
  | `'línea del PNR'` | `'pnrLine'` |
  | `'token'` | `'token'` (same) |

- **Behavior change**: every HTTP attempt, REST or SOAP, now times out after 80 s, response body
  included. Before, a request without a `signal` waited forever. A REST read that times out is
  retried and then throws `SabreGatewayError` with `retryable: true`; with the defaults, one that
  always hangs takes up to 323.5 s to fail. A read in a SOAP session is not retried after a timeout:
  it throws `SabreGatewayError` with `retryable: false` at the first one, and the session may not work
  for the next call, because Sabre may still be running the previous entry. `tickets.fulfill`,
  `tickets.void`, `booking.cancel` with `VOID` and the update of `reservation.confirmAirSegments` and
  `removeAirSegments` throw `SabreUncertainOutcomeError` with `reason: 'TRANSPORT'`, and any other
  write throws `SabreGatewayError` with `retryable: false`; none of them is retried. That includes
  opening a session (`openSession`, `withSession`): Sabre may have opened it, and it cannot be closed,
  so it counts towards the limit of 50 until it expires. Do not reopen in a loop. (#323)
- **Behavior change**: the messages of the errors and warnings that the SDK creates, its log texts and
  the JSDoc are now in English; before, they were in Spanish. For example, `fallo de red` in a
  `SabreGatewayError` is now `network failure`. Messages are not part of the API contract and can
  change in any version: do not compare them. A `SabreGatewayError` from a network failure or a
  timeout has no `status`, but that alone does not identify it: an unrecognized response in
  `reporting.dailySalesSummary` or `reservation.searchByUpdateDate` has no `status` either. The
  classes, `code`, `reason` and the names of the logger events stay the same, and the texts that come
  from Sabre are still returned as they are. (#335)
- **Behavior change**: the `signal` that a custom `fetch` receives is one of the SDK's, which aborts
  with the consumer's (same `reason`) or with the timeout. It now comes in every request, also when
  the call has none (unless `timeoutInMs` is `Infinity`). (#323)
- **Behavior change**: an abort of the consumer's `signal` now rejects the call right away, with the
  signal's `reason`, even if a custom `fetch` ignores the `signal`. (#323)
- **Behavior change**: in the `sabre-client/testing` fake, `booking.get` returns the flights and seats
  sent to `booking.create`, with `startDate` on the first departure, instead of `XX100`, `XX101`…
  Bookings seeded in `bookings` stay the same. (#326)
- **BREAKING**, only in the types of `sabre-client/testing`: `QueueFakeCommand` has three new values
  (`bargainFinderMax`, `revalidateItinerary` and `getSeats`), so an exhaustive `switch` over it stops
  compiling, and `QueueFake` has a new required member, `ticketing`, so an object of your own typed as
  `QueueFake` needs it too. (#326)

### Added

- `timeoutInMs`, in the configuration of `Sabre` and `SabreLegacy` and in the options of every
  request: the timeout of each HTTP attempt, in milliseconds. The call wins over the client, and
  `Infinity` disables it. (#323)
- `isSabreError(error)` tells whether an error is a `SabreError` or one of its subclasses,
  `SabreWarning` included. The `TypeError` that the SDK throws for invalid input is not one: it gives
  `false`. Unlike `instanceof SabreError`, it also works with two copies of the package: two versions
  in `node_modules`, or a client kept across a hot reload. Both copies have to be this version or
  later. `instanceof` works as before. (#322)
- The interfaces that the public types extend now have a public name: `SabreConfigBase`,
  `BuildCredentialsOptionsBase`, `VoidTicketsRequestBase`, `QueueParagraphSegmentBase` and
  `AirSegmentUpdateOptions`. (#322)
- The `sabre-client/testing` fake answers Bargain Finder Max, Revalidate Itinerary and Get Seats (by
  reservation payload and by `pnrLocator`), so the whole flow runs without the network, from the
  search to the void. The flights and prices are made up and always the same, and a ticket for those
  flights costs what the search said. `fake.calls` records `bargainFinderMax`, `revalidateItinerary`
  and `getSeats`, three new values of `QueueFakeCommand`. (#326)
- `fake.ticketing.next({ fulfill, void })` chooses the next ticketing outcome on a fake that is
  already running. It goes before the outcomes still pending. Its types are
  `QueueFakeTicketingControl` and `QueueFakeNextOutcomes`. (#326)
- `sabre-client/testing` also exports, as types, those of the main entry that its own types mention:
  `SabreUncertainOutcomeReason`, `TripSearchErrorReason`, `QueueActivityCounters`, `QueueRef`,
  `DailySalesTransaction`, `DailySalesPayments`, `DailySalesPaymentDetail` and the
  `ReservationHistory*` ones (`Transaction`, `FlightSegment`, `Seat`, `Text` and `Accounting`). (#322)

### Changed

- Importing a small utility from `sabre-client` no longer pulls the whole SDK into a browser bundle.
  With esbuild, minified, `sabreCommandLength` goes from 121 KB to 125 bytes, and `Sabre` from 158 KB
  to 40 KB, because it no longer brings the SOAP code and the XML parser. The package now has one file
  per module instead of a single `dist/index.js`. The imports and the public API stay the same. Only
  code that reads files of `dist/` by path, which was never supported, notices it: `dist/index.js`
  needs the files next to it, and `dist/anonymize.js` is now `dist/anonymize/index.js`. In Node.js,
  the first `import` of the package takes a few milliseconds more. (#324)
- The type declarations no longer show the internal constructors and methods of `Air`,
  `BookingManagement`, `TicketsManagement`, `QueueManagement`, `SessionReservation`,
  `SessionReporting` and `SabreSession`. These classes are exported only as types: the SDK creates
  them. (#322)

## [0.10.0] - 2026-12-18

Voiding tickets without cancelling the booking (`sabre.tickets.void`), and a stricter reading of
what may or may not have happened in an issuance, a void or a PNR update: several cases that came
out as a raw error, a rejection or a success now throw `SabreUncertainOutcomeError`. The entries
marked **Behavior change** below can break code that catches the old errors. It is published under
the `next` dist-tag first, and `0.9.3` stays on `latest`.

### Added

- `booking.get` returns `respondedAt`: Sabre's `timestamp` in ISO 8601 UTC
  (`'2026-11-06T17:34:16Z'`), like the SOAP results. An explicit zone is kept as it is.
  `timestamp` stays as it arrived. `respondedAt` is missing if Sabre does not send `timestamp` or
  its format is not recognized. The `sabre-client/testing` fake now sends `timestamp` in Get
  Booking, so `respondedAt` is there too. (#273)
- `sabre.tickets.void` (Void Flight Tickets): voids tickets without cancelling the booking, by
  `tickets` or by `confirmationId`, never both. It is never retried, and two tickets with the same
  13 characters throw a `TypeError` without calling Sabre. It returns `status: 'voided'`, or
  `'partial'` if `ALLOW_PARTIAL_CANCEL` left some out. An outcome the SDK cannot confirm throws
  `SabreUncertainOutcomeError` with `operation: 'tickets.void'`. What counts as a rejection
  (`SabreBusinessError`) is the rule of `booking.cancel` with `VOID` described in *Fixed* (#298),
  plus `UNABLE_TO_VOID_TICKET` when a single ticket was requested by number: the README lists the
  cases. The `sabre-client/testing` fake simulates it and records it as `voidTickets`; it shares
  the `ticketing.void` list, and all its outcomes, with `booking.cancel`. (#237)
- `SabreUncertainOutcomeError.requestedTickets`, optional: the tickets of the request, when
  `tickets.void` was called by `tickets`. (#237)
- Scripts to try the SDK against Sabre, in the repository and not part of the package:
  `scripts/validate-queue-process.mjs` (`session.queue.process`, in CERT),
  `scripts/validate-tickets.mjs` (`tickets.fulfill`, `tickets.verify` and `tickets.void`, in CERT)
  and `scripts/validate-daily-sales.mjs` (`reporting.dailySalesSummary`). (#300, #301, #302)

### Changed

- `booking.cancel`: when the description of `END_TRANSACTION_PROBLEM` carries Sabre's Java object
  dump, the message of the `SabreWarning` (and of the `SabreUncertainOutcomeError` of a void) now
  reads `value (code)` for each message. Any other text is kept as it is, `code` and `raw` do not
  change, and neither does when the error is thrown. (#273)
- Docs of `removeAirSegments`, no change in behavior: in production, deleting `UN` segments also
  removed the `TKNE` SSRs linked to them and the PNR's `TicketingRequest` entries, and neither
  `changed` nor `warnings` reports it. Deleting `UN` segments is now proven in production; `HX` is
  still untested (#272).

### Fixed

- **Behavior change** in `tickets.fulfill` and in `booking.cancel` with
  `flightTicketOperation: 'VOID'`: cases where Sabre may have issued or voided came out as a raw
  error or as a rejection, since `0.7.0`. They now throw `SabreUncertainOutcomeError`, as
  documented (#296):
  - A timeout or an abort with its own reason, after the request was sent, gives
    `reason: 'ABORTED'`. Before, `AbortSignal.timeout(ms)` threw the raw `TimeoutError` and
    `controller.abort(reason)` threw `reason`. Both are now in `cause`. **If you catch
    `TimeoutError` or your own reason around these two calls, catch
    `SabreUncertainOutcomeError` too.**
  - A connection cut while reading the body gives `reason: 'TRANSPORT'`, with the original error in
    `cause`. Before, it threw the raw `TypeError`, the same class as the local validation.
  - `booking.cancel` with `VOID`: `END_TRANSACTION_PROBLEM` gives the uncertain error also when it
    comes with another error or with a category other than `WARNING`. Before, it threw
    `SabreBusinessError`, which is now in `cause`.
- `tickets.fulfill` and `booking.cancel` with `VOID`: if the `signal` is already aborted when the
  request is about to be sent, nothing is sent and the signal's reason is thrown as is. Before, an
  `AbortError` in that case gave `reason: 'ABORTED'`, and `onRawRequest` was called. (#296)
- **All REST calls, reads included**: aborting with a `SabreGatewayError` `401` from another
  operation (`controller.abort(error)`) now throws that reason without asking for a new token.
  Before, the SDK took it for a `401` of this request and asked for another token; if that failed,
  the token error came out instead of the reason. In `tickets.fulfill` and `booking.cancel` with
  `VOID`, that hid an uncertain outcome: with the request already sent, it is now `ABORTED`. A
  real `401` still refreshes the token once. (#296)
- The message and the docs of an uncertain void pointed to `tickets.verify`, which tells whether a
  ticket was issued. They now point to `booking.get` and `ticketStatusCode: 'TV'`. (#296)
- **Behavior change** in `booking.cancel` with `flightTicketOperation: 'VOID'`: a `200` that does
  not settle whether the tickets were voided now throws `SabreUncertainOutcomeError` (#298):
  - Without `voidedTickets` or a recognizable error (`{}`, `[]`, `errors` with another shape, or
    only warnings): `reason: 'UNPARSEABLE'`. **Before, most of these were returned as a success.**
    The exception is `errors` with objects that have neither `type` nor `category`: before, it
    threw `SabreBusinessError` with `code: undefined`, which is now in `cause`. Any warnings are in
    `warnings`.
  - An error together with `voidedTickets`: `reason: 'PARTIALLY_APPLIED'`, with the voided tickets
    in `tickets`. Before, it threw `SabreBusinessError`, which is now in `cause`.
  - `INTERNAL_SERVER_TIMEOUT`, alone or with another error: that same `reason`. Before, it threw
    `SabreBusinessError`, which is now in `cause`.
  - Any other error without `voidedTickets`, unless it is a rejection:
    `reason: 'DOWNLINE_SERVICE_ERROR'` for that error and `'UNPARSEABLE'` for the rest, such as
    `UNABLE_TO_VOID_TICKET` alone or `UNABLE_TO_CANCEL`. Before, it threw `SabreBusinessError`,
    which is now in `cause`. **If you catch `SabreBusinessError` around a void, catch
    `SabreUncertainOutcomeError` too.**
  - `SYSTEM_SLOW_DOWN`, always, even with `NO_ITEMS_CANCELLED` or as a warning: Sabre says the
    operation may be partially completed. `reason: 'UNPARSEABLE'`, or `'PARTIALLY_APPLIED'` with
    `voidedTickets`, and it is the main error in `cause`. **Before, as a warning, it was returned
    as a success**; as an error, it threw `SabreBusinessError`.
  - `NO_TICKETS_VOIDED` as a warning, without `voidedTickets`: `SabreBusinessError`, because
    nothing was voided. **Before, it was returned as a success.** With `voidedTickets`, which was
    also a success, it is now `'PARTIALLY_APPLIED'`.

  Without `voidedTickets`, it is a rejection (`SabreBusinessError`) only if Sabre says it did
  nothing (`NO_ITEMS_CANCELLED`, as with `VOID` on a booking without tickets, or
  `NO_TICKETS_VOIDED`) or if every error has category `BAD_REQUEST` or `RESOURCE_NOT_FOUND`.
  Warnings count too, except `CLOSE_SESSION_WARNING`: a validation error next to a
  `DOWNLINE_SERVICE_ERROR` warning is uncertain. Anything unreadable in `errors` or in
  `voidedTickets` is never a rejection. Before, a validation error in those cases threw
  `SabreBusinessError`.
- **Behavior change** in `tickets.fulfill` and `booking.cancel` with `VOID`: if the token request
  fails with a `5xx` or a network error and the issuance or the void was never sent, the original
  error is thrown (`SabreGatewayError`). Before, it came out as `SabreUncertainOutcomeError`
  (`GATEWAY_5XX` or `TRANSPORT`), although nothing had been issued or voided. If the request had
  already been sent (a `401`, then a `5xx` or a network error when renewing the token), it is still
  uncertain. (#298)
- **Behavior change** in `tickets.fulfill` and `booking.cancel` with `VOID`: any HTTP status
  `>= 500` gives `reason: 'GATEWAY_5XX'`. Before, only `500`, `502`, `503` and `504` did, and
  others, such as a proxy's `520` or `524`, threw `SabreGatewayError`, which is now in `cause`.
  For `4xx` statuses, see the next entry. (#298)
- **Behavior change** in `tickets.fulfill`, `tickets.void` and `booking.cancel` with
  `flightTicketOperation: 'VOID'`: a gateway `4xx` other than `400`, `401`, `403` and `429` (for
  example `404`, `408`, `409` or `499`, usually without a Sabre body) now throws
  `SabreUncertainOutcomeError` with `reason: 'UNPARSEABLE'`, and the `SabreGatewayError` in
  `cause`. Before, `tickets.fulfill` and the void of `booking.cancel` threw that
  `SabreGatewayError`, which read as "not issued" or "not voided" although Sabre may have done it.
  It is never retried. `400`, `401`, `403` and `429` still throw `SabreGatewayError`. After a
  `401`, a `4xx` from the token request also does: the token request's `SabreGatewayError` is
  thrown. `booking.cancel` without `VOID` does not change. **If you catch `SabreGatewayError`
  around `tickets.fulfill` or a void, catch `SabreUncertainOutcomeError` too, and verify before
  retrying.** (#304)
- **Behavior change** in the same three calls: a gateway `429` now has `retryable: false`, as for
  any other rejection of an issuance or a void. Before, it had `retryable: true`. The SDK never
  retried it, but code that reads `retryable` could have issued or voided again. A `429` of the
  token request, and a `429` in any other method, keep `retryable: true`. (#304)
- **Behavior change** in `reservation.confirmAirSegments` and `reservation.removeAirSegments`: once
  the update was sent, any error that is not a `SabreError` gives `SabreUncertainOutcomeError` with
  `reason: 'TRANSPORT'` and the original error in `cause`. Before, it was thrown raw. The usual
  case is a connection cut while reading the response, a `TypeError`, the same class as the local
  validation. A `TimeoutError` that does not come from your `signal` is another. An abort still
  gives `ABORTED`, and an error in the read before the update is still thrown as is: nothing was
  written. (#298)
- `sabre-client/testing`: `ticketing.void` also forces `INTERNAL_SERVER_TIMEOUT`,
  `DOWNLINE_SERVICE_ERROR` and `PARTIALLY_APPLIED`. The last one needs two or more live tickets and
  does not go with `errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL'`: otherwise the fake answers a
  `400` `NOT_SIMULATED` that says why (`SabreGatewayError`), voids nothing and leaves the outcome
  in the list. (#298)

Apart from that abort with a foreign `401`, reads and `booking.cancel` without `VOID` do not
change. Neither do the `SabreError`s that mean a rejection (`400`, `401`, `403`, `429`, business
errors), except the `SabreBusinessError`s of a void listed above, which are now in the `cause` of
an uncertain error. A void still throws `SabreBusinessError` when Sabre says nothing was done or
every error is a validation one, unless it comes with `voidedTickets`, `SYSTEM_SLOW_DOWN`,
`END_TRANSACTION_PROBLEM`, `INTERNAL_SERVER_TIMEOUT` or something unreadable.

### Documentation

- README: with `range`, the `totals` of `queue.count` are those of the range. (#273)
- JSDoc and READMEs on `placedAt`, no change in API or behavior: in `access`, `ignore` and
  `remove` it is when the PNR was created, not its last change. In `list` it is still when the PNR
  was placed on the queue. Measured in production; no official source says it. (#222)

## [0.9.3] - 2026-12-01

Packaging patch. It brings what `[0.9.2]` describes, because `0.9.2` was published with the
`dist/` of the `0.9.1` build: the tarball does not export `HISTORY_ENTRY_WITHOUT_ACTION` and its
`dist/index.js` still says `VERSION = "0.9.0"`. No change in `src/` apart from `VERSION`, and none
in the `exports` map or in behavior (#290).

### Fixed

- `npm publish` now builds before packing: `package.json` gets
  `"prepublishOnly": "npm run build"`. Before, it packed whatever `dist/` was in the folder, which
  is how `0.9.2` went out with the previous build. `0.9.1` was fine only because it was built
  right before publishing.
- `0.9.3` exports `HISTORY_ENTRY_WITHOUT_ACTION` from `sabre-client` and reports
  `VERSION = '0.9.3'`, as `[0.9.2]` intended. Use `0.9.3` instead of `0.9.2`.

## [0.9.2] - 2026-12-01

Export patch. The only changes are the two fixes below: no change to the `exports` map or to the
behavior of the history.

### Fixed

- `VERSION` (exported from `src/index.ts`) reported `'0.9.0'` in `0.9.0` and also in `0.9.1`; it
  now reports `'0.9.2'`. `test/index.test.ts` compares it with the `version` of `package.json`
  instead of a fixed value, so it cannot fall behind again (#288).
- `HISTORY_ENTRY_WITHOUT_ACTION` is now exported from the public entry
  (`import { HISTORY_ENTRY_WITHOUT_ACTION } from 'sabre-client'`), like `MAX_COMMAND_LENGTH`. In
  `0.9.1` the constant lived in `src/reservation/reservation-history.ts` but only the types of the
  history were re-exported, so it was missing from `dist/index.js` and `dist/index.d.ts`. Its value
  does not change: the `code` of the `SabreWarning` is still `'HISTORY_ENTRY_WITHOUT_ACTION'` (#288).

## [0.9.1] - 2026-11-26

Package metadata and README (#283), plus the fix and the additions of #285 that were waiting
under `[Unreleased]`. The metadata and README change nothing in the code, the `exports` or the
behavior.

### Changed

- `package.json`: the `description` now names REST and SOAP (it only named REST), and the package
  gets `keywords` and an `author` (a name and the GitHub profile, with no email). The `keywords`
  and `author` had been missing since `0.3.0-next.0`.
- `README.md` and `README.es.md` open with what the package is: a title, a two-line summary,
  `npm install sabre-client`, a short REST and SOAP example and the link to the other language,
  plus a line saying it is an independent project and not an official Sabre product. The
  rewrite notice and the version status moved below that opening; they were not removed.

### Fixed

- `session.reservation.history`: a `GeneralInfo`, `Remark`, `FlightSegment` or `Seat` without
  `@Action` no longer throws `SabreGatewayError` and loses the whole history. The official
  sample sends `<GeneralInfo><Text>INVOICE</Text></GeneralInfo>` that way. The element is kept
  with `action: ''` (the type stays `string`) and `warnings` gets one `SabreWarning`
  (`service: 'itineraryHistory'`, `code: 'HISTORY_ENTRY_WITHOUT_ACTION'`) per kind of element,
  with the count and the `rph` of the transactions, never the `Text` (#285).

### Added

- `ReservationHistoryTransaction.seats`: the `Item/Seats/Seat` of each transaction, in order
  (`[]` when there are none), as the new `ReservationHistorySeat` (`action`, `status`, `number`,
  `type` and the flight: `marketingAirline`, `flightNumber`, `bookingClass`, `origin`,
  `destination`, `departureDate`), all as Sabre sends them. The SDK does not interpret `action`
  or `status`, and `CustomerName` is not typed (#285).
- `seats` is a required field of `ReservationHistoryTransaction`: if you build that type by hand
  (your own mocks or fixtures), add `seats: []` to it, or `tsc` will complain (#285).
- The fake of `sabre-client/testing` takes `seats` when seeding a history transaction, and an
  `action: ''` (sent without `Action`) in its entries (#285).

## [0.9.0] - 2026-11-20

Confirming a schedule change, the entry point BX3 asked for (ADR-034). Everything is new and
optional: there are no breaking changes. It is published under the `next` dist-tag first, and
moves to `latest` after BX3 tries it against a real PNR (#272).

### Added

- `session.reservation.confirmAirSegments` (ADR-034): confirms a schedule change by moving the
  PNR's `TK` segments to `HK` with `UpdateReservationRQ` 1.19.0 `CONFIRM-ALL` and the End
  Transaction in the same call. It reads the PNR first (`GetReservationRQ`, `Stateful`): with no
  `TK` it returns `status: 'noop'`, and if the `TK` segments are not exactly
  `expectedSegmentIds` it throws without writing. The result has the air `segments` with their
  `previousStatus`, `changed` and `warnings` (`NOT_APPLIED`). The update is sent exactly once,
  with no retries at all, `PREVIOUS ENTRY ACTIVE` included (#268).
- `SabreReservationUpdateError`, a `SabreBusinessError` (`service: 'updateReservation'`) with
  `reason` (`SEGMENTS_CHANGED`, `SEGMENT_NOT_FOUND`, `SEGMENT_ID_MISMATCH`,
  `SEGMENT_STATUS_NOT_ALLOWED` or `SABRE_ERROR`), `severity`, `expectedSegments` and `actualSegments` (segment ids). An error from
  Sabre in the update (`Errors/Error` or `stl:ApplicationResults/Error`) sends
  `IgnoreTransactionLLSRQ` 2.0.0 first. What may have reached Sabre without a clear answer throws
  `SabreUncertainOutcomeError` with `operation: 'reservation.confirmAirSegments'` and the locator
  in `confirmationId`; close the session and read the PNR again in a new one (#268).
- The `PREVIOUS_ENTRY_ACTIVE` reason of `SabreUncertainOutcomeError`: `PREVIOUS ENTRY ACTIVE` as
  an `stl:Error` in a write that commits in the same call (#268).
- The `retryPreviousEntryActive` option of the SOAP request (internal): `false` turns off the
  fixed `PREVIOUS ENTRY ACTIVE` retry scheme for writes with End Transaction (#268).
- The `ReservationAirSegment`, `ReservationUpdateWarning` and `ConfirmAirSegments*` types, and the
  `sabre.reservation.ignoreFailed` log event (#268).
- `session.reservation.removeAirSegments` (ADR-034): deletes the air segments you pick (the old
  `UN`/`HX` flights of a schedule change) with one `ProductUpdate op="D"` per segment in a single
  `UpdateReservationRQ` 1.19.0, with the End Transaction in the same call. It reads the PNR first:
  a segment that is not there throws `SEGMENT_NOT_FOUND`; one whose `Product@id` (what `op="D"`
  deletes) is missing or differs from its id throws `SEGMENT_ID_MISMATCH`; and one whose status
  is not in `allowedStatuses` (default `UN` and `HX`, never `HK`) throws
  `SEGMENT_STATUS_NOT_ALLOWED`. Nothing is written in any of those cases. The result has the
  remaining `segments`, `changed` and `warnings` (`NOT_APPLIED` when a segment is still there or
  its `UpdateResult` is not `SUCCESS`). Same errors, uncertain outcomes
  (`operation: 'reservation.removeAirSegments'`) and no-retry rule as `confirmAirSegments` (#269).
- The `PARTIALLY_APPLIED` reason of `SabreUncertainOutcomeError`: the update got `Errors` from
  Sabre, but an `UpdateResult` with `SUCCESS` (in `removeAirSegments` or `confirmAirSegments`),
  or a requested segment missing from a `Reservation` that lists air segments
  (`removeAirSegments`), shows that part of it went through. No `IgnoreTransaction` is sent
  (#269).
- The `UNEXPECTED_CHANGE` warning, in `confirmAirSegments` and `removeAirSegments`: `changed`
  lists segments that were not asked for, in its `segmentIds` (#269).
- `ReservationAirSegment.productId` (`Segment/Product@id`) and the `SEGMENT_ID_MISMATCH` reason
  of `SabreReservationUpdateError` (#269).
- The `RemoveAirSegments*` types and the `DEFAULT_REMOVABLE_STATUSES` and
  `REMOVE_AIR_SEGMENTS_OPERATION` constants (#269).
- `sabre-client/testing`: `reservationUpdate` seeds PNRs with their air segments for
  `session.reservation.confirmAirSegments` and `removeAirSegments`. The fake answers
  `GetReservationRQ`, `UpdateReservationRQ` (`CONFIRM-ALL` and `ProductUpdate op="D"`) and
  `IgnoreTransactionLLSRQ`, keeps each PNR's state
  (`fake.airSegments(locator)`) and records the `receivedFrom` of each write in `fake.calls`.
  `reservationUpdate.outcomes` forces, in order, `notApplied` (optionally with an
  `UpdateResult@Status`), `sideEffects` on segments nobody asked for, a Sabre error (with
  `removed` for a partial removal), or an uncertain outcome per `reason`, with `applied` to say
  whether the change was saved. A seeded segment's `productId` can differ from its `id` to force
  `SEGMENT_ID_MISMATCH` (#270).

### Notes

- The `SabreUncertainOutcomeReason` union grew (`PREVIOUS_ENTRY_ACTIVE`, `PARTIALLY_APPLIED`) and
  so did `ReservationUpdateErrorReason`. It is not a breaking change at runtime, but an
  exhaustive `switch` over `reason` must now cover the new values.

## [0.8.0] - 2026-11-16

PNR search by update date, the synchronization entry point BX3 asked for (ADR-033). Everything is
new and optional: there are no breaking changes. It is published under the `next` dist-tag first,
and moves to `latest` after BX3 tries it.

### Added

- `session.reservation.searchByUpdateDate` (Search For Itineraries, `Trip_SearchRQ` 4.5.0, view
  `TripSearchTN`): the locators of the PCC's PNRs that changed in a window. `from` and `to` are
  instants and `timeZone` (IANA) is required, with no default: Sabre reads `After`/`Before` in
  local time, and the SDK converts with `Intl`. A string without a zone throws a `TypeError`.
  `anyBranch` is `true` by default. It never sends `ResultAction` (#250).
- The result has `status: 'complete' | 'truncated'` (by the counters, `NumberPages > 1` or the
  `200006` warning, as Sabre's guide describes; not seen in Sabre yet), deduplicated
  `reservations`, `warnings` (`200005`, `200006`, `RESERVATION_ERROR` and `TIMEZONE_MISMATCH`),
  `respondedAt` in UTC and `sabreLocalOffsetMinutes` (#250).
- `SabreTripSearchError`, a `SabreBusinessError` (`service: 'tripSearch'`) with `reason`
  (`NO_PRIMARY_CRITERIA`, `CRITERIA_TOO_WEAK`, `TOO_MANY_RESULTS`, `SEARCH_TIMEOUT`,
  `PCC_NOT_ACCESSIBLE` or `UNKNOWN`) and `severity`, plus `TRIP_SEARCH_MAX_ITEMS` and the
  `SearchByUpdateDate*` types (#250).
- More PNRs than `maxItems` throw `SabreTripSearchError` with `TOO_MANY_RESULTS`: Sabre answers
  `200206` (`severity: 'WARNING'`) with no PNRs, it does not truncate (CERT, #265). Split the
  window and ask again.
- `sabre-client/testing`: the fake answers `Trip_SearchRQ` with `tripSearch` (PNRs seeded by
  creating PCC, the PCCs that can see them and their change instants; a configurable cap; forced
  errors) and `tripSearchTimeZone` (no default), so a wrong zone shifts the window as with Sabre.
  More PNRs than `maxItems` give `200206`, as with Sabre (#265). It does not simulate the delay
  before a change shows up (#251).
- Anonymized `Trip_SearchRS` fixtures: real envelopes from CERT and envelopes built from the
  guide for what was not seen in Sabre (#249), and the CERT run of
  `scripts/validate-search-by-update-date.mjs` (#258).

### Changed

- The published package now includes `CHANGELOG.md` (#252).

### Docs

- `SabreUncertainOutcomeError` in `booking.cancel` only comes with `flightTicketOperation:
  'VOID'`. Without `VOID`, `END_TRANSACTION_PROBLEM` is still a `SabreWarning`, a `5xx` or a
  network failure a `SabreGatewayError`, and an abort an `AbortError`, as in `0.6.0` (#252).

## [0.7.0] - 2026-11-13

Ticket issuance and void (flow W4) and the day's sales report. It has one breaking change, in
`booking.cancel` with `flightTicketOperation: 'VOID'`, marked **BREAKING** below; everything else
is new and optional. It is published under the `next` dist-tag first, and moves to `latest` after
sabre-playground runs W4 in CERT. Issuance and void were recorded in CERT in #231.

### Added

- `sabre.tickets.fulfill` (Fulfill Flight Tickets): issues the tickets (and EMDs) of a booking
  with its stored price quote. It returns `status: 'issued'` or `'partial'`; **`partial` is not a
  complete issuance**: some passengers have no ticket. A ticket that was not issued throws
  `SabreBusinessError` (for example `PRICE_MISMATCH` or `BOOKING_FULFILLED`) or
  `SabreGatewayError`. It is **never retried**, and `retry.maxRetries` other than 0 throws a
  `TypeError` without calling Sabre. The SDK sends `acceptPriceChanges: false` and
  `priceQuoteExpirationMethod: 'Quit'` unless you pass other values (#235).
- `sabre.tickets.verify`: reads the booking with Get Booking and says whether the tickets are
  there: `issued`, `notCommitted` (the `expectedTickets` are missing from the PNR, a ghost ticket)
  or `notFound`. It looks at each ticket's `ticketStatusCode`, not `isTicketed`, which stays `true`
  after a void. It never issues (#235).
- `SabreUncertainOutcomeError`: issuance or void may or may not have happened. It has
  `operation` (`'tickets.fulfill'` or `'booking.cancel'`), `confirmationId`, `reason`, the
  `tickets` Sabre managed to return, `warnings` and `cause`. Fulfill throws it for
  `UNABLE_TO_RETRIEVE_TICKETS`, `FULFILLMENT_NOT_CONFIRMED`, `INTERNAL_SERVER_TIMEOUT` (unless
  Sabre says no new tickets were issued), `DOWNLINE_SERVICE_ERROR`, `PAYMENT_CARD_ISSUE`, tickets
  with `isCommitted: false` (`NOT_COMMITTED`), a network failure, a `5xx`, an unreadable body and an
  abort after the request was sent (`ABORTED`). Verify with `tickets.verify` before retrying
  (#235).
- `session.reporting.dailySalesSummary` (the DQB «Summary», `DailySalesSummaryRQ` 1.2.2): the
  PCC's transactions for one day, with sales, refunds, voids, EMDs and MCOs, and the day's totals.
  Dates and times come **as Sabre sends them, without a time zone** (local time of the PCC in
  production). `status` is `complete`, `incomplete` (with `failedDocuments`) or `deferred` (ask
  again later); only `complete` is the whole day. It carries passenger names. Another PCC needs
  Branch Access, and without it Sabre answers `45100` (`SabreBusinessError`) (#224, ADR-030).
- The queue fake in `sabre-client/testing` answers `dailySalesSummary`: `dailySales` seeds the
  transactions per PCC and date, or forces `incomplete`, `deferred` or an error, and
  `dailySalesTimeZone` sets which day "today" is without `date` (UTC by default) (#225).
- The same `fake.fetch` answers the REST client too: the token, Create, Get and Cancel Booking,
  and Fulfill Flight Tickets. `bookings` seeds bookings, and `ticketing` forces the next outcomes
  of `tickets.fulfill` and of the void (`issued`, `partial`, every reason of
  `SabreUncertainOutcomeError`, the four `DOWNLINE_SERVICE_ERROR`s seen in CERT, any other Fulfill
  error) (#242).
- `sabreCommandLength` and `MAX_COMMAND_LENGTH` are now public exports, so a client can check a host
  command's length with the same rule `session.command()` uses before sending it (#233).

### Changed

- **BREAKING**: `booking.cancel` with `flightTicketOperation: 'VOID'` no longer returns an
  `END_TRANSACTION_PROBLEM` warning in `warnings`: it throws `SabreUncertainOutcomeError` with
  `reason: 'END_TRANSACTION_PROBLEM'`, because a void cannot be undone and it is not known whether
  it happened. With `VOID`, a network failure, a `5xx`, an unreadable body and an abort after the
  request was sent also throw `SabreUncertainOutcomeError` (`TRANSPORT`, `GATEWAY_5XX`,
  `UNPARSEABLE`, `ABORTED`). Check with `sabre.tickets.verify` (a voided ticket is `TV`) or
  `booking.get` before retrying. A cancel without `VOID` is unchanged (#236).

## [0.6.0] - 2026-11-10

Queue filters for sabre-playground, with no breaking changes: every new field is optional, and
`count` and `activity` without them send and return the same as in `0.5.1`. It is published under
the `next` dist-tag first, and moves to `latest` after sabre-playground tests it in CERT. The host
behavior behind these filters was recorded in CERT and production, read-only, in #213.

### Added

- `queue.count` takes `queue` (one queue), `range: { start, end }` (a range of numeric queues) and
  `selection` (up to 8 filters, as in `access`). With `range`, every queue in the range comes back,
  empty ones with `count: 0`. `selection` counts only the PNRs that match and needs `queue`;
  `queue` with `range`, or `selection` without `queue`, throws a `TypeError` without calling Sabre,
  since Sabre rejects both (#212, tested in CERT and production in #213).
- `QueueCountResponse.totals.unfiltered`: with `selection`, how many PNRs the queue has before
  filtering, from a `Totals` without `Type` that the design does not mention (#212).
- `QueueCountResponse.additionalInfo` (`QueueAdditionalInfo`), from `AdditionalQueueInfo`. Typed
  from the design: no real response has carried it yet (#212).
- `QueueRange` type. The queue fake answers `count` with `queue` and `range` like production
  (#212); `selection` in the fake is below (#202).
- `queue.activity` takes the same `queue` or `range` as `count` (not both, `TypeError` without
  calling Sabre). With `queue`, Sabre returns only that queue and no `totals`; with `range`, every
  queue in the range, even with all counters at 0, and the range's `totals`. The queue fake does
  the same (#203, recorded in production in #213).
- The queue fake simulates `selection` for `QD`, `AK`, `AL`, `PI` and `AC` in `access`, `list` and
  `count` (`QUEUE_FAKE_SELECTION_FUNCTIONS` in `sabre-client/testing`). `access` walks only the
  matching PNRs and ends with `END OF DISPLAY`; `list` returns only the matching `Line`s and
  rejects codes other than `QD` and `AK` like Sabre; `count` counts the matches and sends the
  unfiltered total. Other codes still get the "not simulated" host error (#202).

## [0.5.1] - 2026-11-09

Fixes from moving sabre-playground to `0.5.0`, with no breaking changes. It was published under
the `next` dist-tag first, and moved to `latest` on 2026-11-09, after sabre-playground tested it in
CERT. It is the first `0.5` release on `latest`: `0.5.0` stayed on `next`.

### Added

- `sabre-client/anonymize`: a new entry point with only `createAnonymizer`, `isSafeHostLine` and
  their types, for browser bundles. Importing `isSafeHostLine` from `sabre-client/testing` pulled
  the queue fake and every `queueFixtures` recording into the bundle (about 230 KB); from
  `sabre-client/anonymize` it is a few hundred bytes. `sabre-client/testing` exports the same as
  before (#192).

- `isMessageQueue(queue)` and `MESSAGE_QUEUE` (`'S'`) in the main entry, to tell the PCC's message
  queue apart from a `QueueRef` without hardcoding `'S'` (#191).

### Fixed

- The docs of `queueFakePnrs` and `queueFixtures` now say why the PNRs of `walk` and `place` have no
  `primaryPassenger`: `list` was recorded without `primaryPassenger: true` (`/LN`), and Sabre only
  sends `PassengerName` with it. The helper was right, and it does not make up a passenger; the
  README shows how to add one with a `map` (#193).

## [0.5.0] - 2026-11-06

Tier 4: queue activity, PNR history, the `S` message queue, `selection` in `list`, `onRawRequest`
and more of the queue fake in `sabre-client/testing`. It has three breaking changes, marked
**BREAKING** below. It is published first under the `next` dist-tag (`npm install
sabre-client@next`), and `latest` stays on `0.4.1` until it is tested.

### Upgrading from 0.4

- **`pcc` is no longer in the config.** Passing it to `new Sabre` or `new SabreLegacy` is a type
  error, and in JavaScript it is ignored. It was never read: the PCC you authenticate with goes in
  `credentials` (`buildCredentials`), and another PCC goes per operation, as `targetPcc` in REST
  or `pcc` in the queue operations.
- **`QueueRef` can be a `string`.** An alphabetic queue like `'S'` is `'S'`, and `count` and
  `place` return it that way instead of `{ name: 'S' }`. Code that does
  `typeof q === 'number' ? … : q.name` must handle the `string` case.
- **A `QueueStep` that is not done has a `kind`.** Check `step.kind === 'pnr'` before reading
  `step.item`; `kind: 'message'` carries a message of the `S` queue.

### Added

- The fake of `sabre-client/testing` answers `queue.activity` and `reservation.history`.
  `numMessages` follows the fake's queues, and the other counters are seeded with the new
  `activity` option (0 by default); the fake's actions do not change them, since no one has tested
  which counter Sabre raises. The history of each PNR is seeded with `histories`; without it, a
  known PNR returns a synthetic creation transaction. Inside a queue, the history of another PNR
  is rejected with `NAK6`, as in CERT. New types `QueueFakeActivity` and
  `QueueFakeHistoryTransaction`, and `QueueFakeCall` gets `locator` and the `'activity'` and
  `'history'` commands. New example `examples/queue-health.mjs`, tested against the fake (#167).

- `queueFakePnrs(fixture)` in `sabre-client/testing`: the PNRs of a recording (`queueFixtures.*`)
  as `QueueFakePnr[]`, ready for `createQueueFake`. The ones from `list` come first, in order, with
  `placedAt`, `placedBy` and `primaryPassenger` from their `Line`, and each one gets the paragraph
  that `access`, `ignore`, `remove` or `place` showed for it (#166).

- `createAnonymizer({ secrets? })` and `isSafeHostLine(line)` in `sabre-client/testing`: the
  anonymization the SDK's queue fixtures are recorded with, so consumers do not have to copy it.
  The anonymizer has `anonymize(text)` for a whole envelope, `maskLine` and `maskParagraph` for
  host-format lines, `aliasOf(locator)` and `leaks(text)`, which lists the real data left. The
  recording scripts now use it, and the output on the existing fixtures did not change. New types
  `Anonymizer`, `AnonymizerOptions` and `AnonymizerLeak` (#165).

- `onRawRequest`, next to `onRawResponse`, in every REST and `SabreLegacy` operation: what the SDK
  sent over the network (`operation`, `protocol`, `method`, full `url`, `headers` without
  `Authorization`, `body` and `attempts`). In SOAP the `BinarySecurityToken` of the envelope is
  `[REDACTED]`. It is called once, with the last attempt sent, before `onRawResponse`, and also
  when no attempt got an HTTP response. It is not called for the OAuth token, `openSession` or
  `close`. A callback that throws logs `sabre.request.rawRequestHookFailed` and the operation goes
  on. The body carries passenger data. New types `SabreRawRequest` and `SabreRawRequestCallback`
  (#160).

- `selection` in `session.queue.list`, as in `access` (up to 8 filters). In the list Sabre only
  accepts `QD` (date placed on the queue) or `AK` (the agent who placed it), and answers any other code with `VALID
  SELECTION CODE FOR QUEUE LIST ARE QD OR AK`, so the SDK throws a `TypeError` without calling
  Sabre. `list` needs no paging: production returned a queue of 1221 PNRs in one response (#162).

- `session.reservation.history(locator)` (Get Itinerary History, `TravelItineraryHistoryLLSRQ`
  2.4.0, the host's `*H`): the PNR history, one entry per transaction, with who signed it, when
  (`createdAt`, with a year) and from which PCC (`pcc`, `aaaPcc`), `receivedFrom`, and what changed
  with its `action`: `flightSegments` with their status, and SSR, ticketing, phones, names and
  emails as text in `generalInfo`, plus `remarks` and `accounting`. What is not typed stays in the
  raw response. It reads both `AAA_PseudoCityCode` (CERT) and `AAAPseudoCityCode` (the sample).
  Inside a queue, Sabre rejects the history of another PNR (`NAK6 -NOT ALLOWED- FINISH OR IGNORE
  OTHER ACTIVITY`, a `SabreBusinessError`) and the walk goes on. The history does not record queue
  placements. New `SessionReservation` and `ReservationHistory*` types (#164).

- `session.queue.activity({ pcc? })` (Get Queue Activity, `QueueAnalysisLLSRQ` 2.0.0, the host's
  `QA`): per queue, the eight counters (`numMessages`, `ended`, `ignored`, `moved`, `removed`,
  `transferred`, `leftMessageToContact`, `unableToReach`), the `totals` for the PCC and
  `analyzedAt`. The queue comes as in `count` (`'S'` for the message queue). It is a read, retried
  like `count`, and it does not need duty code 9. New types `QueueActivity`,
  `QueueActivityCounters`, `QueueActivityRequest`, `QueueActivityResponse` and
  `QueueActivityOptions` (#161).

- `parseQueuePlaceRemark(text)`: splits the `text` of a `QUEUE_PLACE` remark from Get Booking
  (`'Q1W25SEP146/015'`) into `{ pcc, date, queue, pic }` (new `QueuePlaceRemark` type), or `null`
  if it does not have that shape or a part is out of range. `date` stays as `DDMMM`, without a
  year (#163).

- Get Seats response fields that Sabre sends outside the 3.0 spec: `reservationSegmentId` in
  `SeatSegmentRs` (it matches `flights[].itemId` and `allSegments[].id` in Get Booking) and
  `aisles` in `SeatCabinLayout`, with the new `SeatCabinAisle` type. `SeatMap.flightLegRef` can
  now be `null`, as `byPnrLocator` sends it on a nonstop flight (#159).
- `codeShared` in `ScheduleCarrier` (`scheduleDescs[].carrier`) of BFM and Revalidate: the
  operator's name, as Sabre sends it (e.g. `'/AVIANCA'`). It is not in the spec (#159).
- The config accepts credentials from `buildCredentials` whose version is not known at compile
  time (`buildCredentials(options: BuildCredentialsOptions)`), with no `authVersion` in the
  config: new `SabreConfigFromCredentials` and `SabreCredentialsAnyVersion` types. The version is
  taken from the credentials at runtime (Q-084, #159).
- Full `Booking` types for Get Booking and Create Booking, generated from the v1.33 spec: 128
  types with the `Booking` prefix (`BookingFlight`, `BookingFare`, `BookingTraveler`…), all
  exported. `booking.flights[0].flightStatusCode` now reads without a cast. Enums stay open
  (`| (string & {})`), and `Booking` keeps an index signature for fields Sabre adds later. The
  TSDoc notes what Q-091 found: `fares[].hasValidPricing: false` means the purchase deadline
  (`TAW`) has passed, the `TAW` comes in `fares[].creationDetails`, and `updatedDeparture*` is an
  operational delay, not a schedule change (#158).
- `respondedAt` in the SOAP results: `session.command()` and the queue operations (`count`,
  `list`, `access`, `ignore`, `remove` and `place`). It is Sabre's `eb:Timestamp`, in ISO 8601
  UTC (`'2026-11-06T17:34:16Z'`), with a year and a zone, unlike `countedAt` and `placedAt`. An
  end of queue that Sabre sends as an `stl:Error` also carries it (#157).

### Changed

- `queueFixtures` no longer reuses locator aliases across recordings: `place` now uses
  `AAAAAE`–`AAAAAF` and `placeWithoutInstructionCodeInside` uses `AAAAAG`–`AAAAAH` (`walk` keeps
  `AAAAAA`–`AAAAAD`). The signature lines of `walk` and `placeWithoutInstructionCodeInside`, which
  were masked whole (`… XXXXXX X`), now keep their shape with the alias (`… AAAAAA H`), as in
  `place`. Each fixture says so in `postprocessed`. Code that looked for `AAAAAA` in `place` must
  use `AAAAAE` (#166).

- The docs of `placedAt` now say what each date is: in `QueueListEntry` (`list`) it is when the PNR
  was placed on the queue, the date `QD` filters on; in `QueueItem` (`access` and the steps) it is
  the PNR's last change. The values do not change (#162).

- **BREAKING**: `QueueRef` is now `number | string | { name }` (ADR-028). An alphabetic queue
  (one or two uppercase letters, like `'S'`) is a `string` and is sent as `Number="S"`, as Sabre
  expects. `count` and `place` return it as `'S'` instead of `{ name: 'S' }`, which Sabre rejected
  with `INVALID QUEUE NAME FORMAT`. Code that does `typeof q === 'number' ? … : q.name` must
  handle the `string` case. A `{ name }` of one or two uppercase letters, a numeric string (`'12'`)
  and a lowercase letter (`'s'`) throw a `TypeError` without calling Sabre (#169).
- `list({ queue: 'S' })` throws a `TypeError` without calling Sabre: `S` is the PCC's message
  queue, and Sabre does not list it (#169).
- **BREAKING**: `QueueStep` has a `kind` when it is not done: `{ done: false, kind: 'pnr', item }`
  for a PNR, or `{ done: false, kind: 'message', message: { text } }` for a message of the `S`
  queue (new `QueueMessage` type). `access({ queue: 'S' })` and `ignore()` inside it now return
  the message instead of throwing a `SabreGatewayError`, and its end of queue (`END OF DISPLAY` as
  `Paragraph/Text` with status `Complete`) gives `{ done: true }`. Code that reads `step.item`
  must check `step.kind === 'pnr'` first. Showing a message does not remove it (CERT,
  2026-11-06). `process({ queue: 'S' })` and `place` inside `S` throw a `TypeError` without
  calling Sabre (#169).
- `sabre-client/testing`: in the queue fake, `queues['S']` holds messages (`string[]` each), not
  PNRs, and `access` shows them without `Line`. `place` to `S` is not simulated. New
  `fake.messages()` (#169).
- `sabre-client/testing`: the queue fake keeps alphabetic and named queues apart. In
  `QueueFakeOptions.queues`, `'S'` is the alphabetic queue and `'name:HOTELS'` (or `'HOTELS'`) a
  named one, and each response uses the right attribute (#169).

### Removed

- **BREAKING**: `pcc` in the `Sabre` and `SabreLegacy` config, deprecated in `0.4.1`. Passing it
  is now a type error in TypeScript, and in JavaScript it is no longer validated and is ignored.
  No client read it. The PCC you authenticate with goes in `credentials` (`buildCredentials`
  builds it); to work in another PCC, pass it per operation: `targetPcc` in REST, `pcc` in the
  queue operations (#147).

## [0.4.1] - 2026-11-04

### Changed

- `buildCredentials` now returns its `authVersion` in the credentials object, and the `Sabre` and
  `SabreLegacy` config takes it from there when the config has no `authVersion` of its own. With
  `buildCredentials({ authVersion: 'v2', … })`, the config no longer has to repeat
  `authVersion: 'v2'`, in the types or at runtime (#148). A config `authVersion` that does not
  match the credentials throws a `TypeError`. Hand-built credentials work as before.
- New types: `BuiltCredentialsV3`, `BuiltCredentialsV2` and `SabreConfigV2FromCredentials`.

### Deprecated

- `pcc` in the `Sabre` and `SabreLegacy` config. It was a reserved field, and no client reads
  it. It is still accepted and validated as before, and it will be removed in `0.5.0`. The PCC
  you authenticate with goes in `credentials` (`buildCredentials` builds it); to work in another
  PCC, pass it per operation: `targetPcc` in REST, `pcc` in the queue operations.

## [0.4.0] - 2026-11-04

Two additions, with nothing removed or changed in the `0.3.0` API: a helper to build
`credentials` and an escape hatch for host commands in the SOAP session.

### Upgrading from 0.3.0

- **The constructor does not change.** `credentials.username` still takes the full EPR
  (`<user>-<PCC>-<domain>` for v3, `V1:<user>:<PCC>:<domain>` for v2). `buildCredentials` is
  optional.
- **Examples and scripts use one set of variables.** `SABRE_USERNAME` is now the EPR user alone,
  not the full EPR, and `SABRE_ORGANIZATION` is gone. `SABRE_PCC`, `SABRE_DOMAIN` (`AA` by
  default), `SABRE_PASSWORD` and `SABRE_CLIENT_ID`/`SABRE_CLIENT_SECRET` complete it; see
  `.env.example`.
- **DEVCENTER credentials no longer work in the examples.** `DEVCENTER` is a group, not a PCC,
  and `buildCredentials` only takes a PCC of 3 or 4 characters.

### Added

- `buildCredentials` builds the `credentials` object from the EPR user, PCC, domain (`AA` by
  default) and password, plus the optional `clientId`/`clientSecret`. The same object works for
  `Sabre` and `SabreLegacy`: there is one set of credentials for REST and SOAP, and the OAuth
  version only changes the `username` format. It does not read environment variables.
- `session.command(command, options?)` sends a host command (`SabreCommandLLSRQ` 2.0.0) inside a
  SOAP session and returns the screen as text, plus `warnings` and `messageId`. The command is sent
  as is (`¥`, not `‡`), it is not retried unless `{ idempotent: true }`, and a host message on the
  screen does not throw. The screen comes back untrimmed, and a command longer than 1023 characters
  (counted as Sabre does: `!`, `%`, `$`, `&`, `¥` and `§` count 2) throws a `TypeError` without
  calling the network. The debug log carries only the first token of the command.

### Changed

- Get Seats `byPnrLocator` is now checked against Sabre (sandbox), with a booking created in
  the PCC used to authenticate. The "not checked against Sabre yet" limitation no longer
  applies; reading a booking from another PCC is still not possible, because the request has
  no `targetPcc`. In sandbox, seats come back as free (`F`) even when the PNR holds them.

## [0.3.0] - 2026-11-02

**Complete rewrite.** It is not an incremental update to
`0.2.4`: the package is rebuilt from scratch on a different architecture, and code written
against `0.2.4` will not work unchanged. Since the package is still `0.x`, the rewrite ships
as a minor bump. Versions `0.2.4` and earlier stay published as they are.

`0.3.0` covers Tier 1 and Tier 2 (Get Seats) of the Air Booking flow and Tier 3 (SOAP sessions
and queues). Get Ancillaries is NDC only and moved to after `0.3.0`.

### Added

- `Sabre` REST client, configured with an explicit `SabreConfig` object. The SDK never reads
  environment variables. `environment` selects sandbox (CERT) or production.
- Authentication with OAuth Token Create v3 (default) or v2 (`authVersion`), handled
  internally: in-memory token cache, proactive renewal before expiry, a single in-flight token
  request shared by concurrent calls, and one reactive retry on `401`.
- Optional `tokenStore` (`SabreTokenStore`) to reuse the token between processes.
- `sabre.air.bargainFinderMax`: Bargain Finder Max v5, with the `groupedItineraryResponse`
  references resolved into self-contained itineraries.
- `sabre.air.revalidateItinerary`: Revalidate Itinerary v5, plus
  `buildRevalidateItineraryRequest` to build the request from a Bargain Finder Max itinerary.
  Its own error catalog (`NO FARE FOR CLASS USED`, `NO SUCH FLIGHT`, …) gives stable, non-retryable
  `SabreBusinessError` codes.
- `sabre.booking.create`: Create Booking from the Booking Management API v1 through the ATPCO
  path (`flightDetails`), plus `buildBookingFlightDetails` to build `flightDetails` from a
  revalidated itinerary. It is never retried automatically. Warnings and non-fatal errors are
  returned on the result instead of being thrown. A request with
  `agency.ticketingPolicy: 'FUTURE_TICKETING'` and no `agency.futureTicketingPolicy` throws a
  `TypeError` before calling the network, since Sabre always rejects it.
- `sabre.air.getSeats`: Get Seats v3, seat map with availability and prices. One function for
  both endpoints: without `pnrLocator` it calls `byReservationPayload`, with `pnrLocator` it
  calls `byPnrLocator`. An empty `pnrLocator`, or one mixed with payload fields, throws a
  `TypeError` before calling the network. Get Seats has no published error catalog: `errors[]`
  without a seat map throws a non-retryable `SabreBusinessError`; otherwise errors and
  `warnings[]` are returned on the result. `onRawResponse` gets `air.getSeatsByPayload` or
  `air.getSeatsByPnrLocator` as `operation`. Prices are typed as `number | string`, because
  production sends numbers although the spec says strings. Known limitation: `byPnrLocator`
  has no `targetPcc`, so it cannot read a booking created in another PCC (Sabre answers
  `502 Viewership is restricted for the PNR`), and it has not been checked against Sabre yet.
- `buildSeatAvailabilityRequest` to build the Get Seats request from a revalidated itinerary
  (segments `S1`, `S2`, …, fare components and passengers). `segments` picks flights by number,
  starting at 1.
- Seat selection in `buildBookingFlightDetails`: `seats: [{ segmentIndex, travelerIndex, number }]`
  goes to `flightDetails.flights[].seats[]` (ATPCO, by seat number; `seatOffers` is NDC only and
  not supported). Both indexes start at 1. Invalid seat numbers or indexes throw a `TypeError`,
  and `sabre.booking.create` also checks `travelerIndex` against `travelers`. With
  `seatAvailability` (the Get Seats result), a chosen seat that has a price makes
  `sabre.booking.create` log a `sabre.booking.seat.priced` warning and book anyway.
- `sabre.booking.get`: Get Booking from the Booking Management API v1. The booking fields come
  at the top level of the response, as Sabre defines them. It throws only when there is no
  booking (for example `BOOKING_NOT_FOUND`); otherwise warnings and partial errors are
  returned on the result. Transient failures (`INTERNAL_SERVER_TIMEOUT`,
  `DOWNLINE_SERVICE_FAILURE`, gateway `429`/`5xx`) are retried.
- `sabre.booking.cancel`: Cancel Booking from the Booking Management API v1, for the whole
  booking (`cancelAll`) or by `itemId`. It is never retried automatically, and combinations
  that Sabre always rejects throw a `TypeError` before any request is sent.
  `NO_ITEMS_CANCELLED` throws `SabreBusinessError` even though Sabre sends it as a warning.
- Typed error hierarchy: `SabreError`, `SabreGatewayError`, `SabreOrchestrationError`,
  `SabreBusinessError` and `SabreWarning`, each with `retryable`. `SabreBusinessError` carries
  the `warnings` and other `errors` that arrived with it. `SabreError.raw` keeps the
  original response fragment; it can contain credentials or passenger data and is not
  enumerable.
- Retries with exponential backoff and full jitter (500 ms floor), only for idempotent
  operations, configurable per client and per request.
- `onRawResponse` request option on every REST operation: it receives Sabre's raw response
  (`SabreRawResponse`: `operation`, `status`, `headers`, `body` as text, `attempts`) once, from
  the last HTTP attempt, before the operation returns or throws. Token requests are not
  delivered. If the callback throws, the operation carries on and the SDK logs
  `sabre.request.rawResponseHookFailed` without the body. The body contains passenger data and
  never reaches the logger.
- Injectable `logger` that emits structured events and always redacts secrets, the
  `Authorization` header and passenger data.
- Gateway errors (`SabreGatewayError`) take their `code`, best effort, from `errorCode`,
  `error`, `errors[0].code` or `errors[0].type`, and add `errors[0].descriptionText` (or
  `errors[0].description`) to the message when Sabre sends it.
- `SabreLegacy` SOAP client, with the same `SabreConfig` as `Sabre`. The session's user, PCC and
  domain come from `credentials.username`. It opens `SessionCreateRQ` 2.0.0 when the credentials
  have `clientId` and `clientSecret`, and 1.0.0 when they have neither. Both were checked in
  production.
- SOAP sessions: `legacy.withSession(callback)` opens a session and always closes it, and
  `legacy.openSession()` hands it over with an idempotent `close()`. A session is exclusive: a
  second concurrent call throws `TypeError` without calling the network. `session.ping()`,
  `session.idleMs` and `openSession({ keepAlive: true })` (a ping after 13 minutes of
  inactivity). No session pool, and no automatic reopening.
- `SabreSessionError`, a subclass of `SabreGatewayError` with `kind`: `'limit'`, `'invalid'`,
  `'expired'` or `'blocked'`. After one, the session is unusable and later calls throw without
  calling the network.
- Queue Management in `session.queue`: `count`, `list`, `access`, `ignore`, `remove`, `place` and
  `exit`, with `QueueRef` (a queue number from 0 to 511, or `{ name }`). The end of the queue is a
  result (`{ done: true, reason: 'end-of-display' | 'empty' }`), not an error. The operations that
  move forward return the next PNR. `session.queue.state` tracks whether the session is inside a
  queue. `place` requires `instructionCode` (the PIC) in every target, because production rejects
  a `place` without it.
- `session.queue.process(request, callback)` walks a queue, runs the action the callback returns
  (`remove`, `ignore` or `place`) and always leaves the queue, with an optional `limit`.
- `parseQueueParagraph`, a best-effort parser for the host-format PNR of a queue item: queue
  notices, names, segments, the ticketing field and the received-from line. Lines it does not
  recognize go to `unparsed`. `resolveHostDate` resolves the year of a host date against a
  reference date.
- SOAP reliability: `onRawResponse` on every `SabreLegacy` operation, with the whole envelope
  and the session token replaced by `[REDACTED]`. Retries: reads (`count`, `list`, `ping`) are
  retried on transient failures. The operations that move the cursor are retried only on
  `USG_*_BUSY` and `PREVIOUS ENTRY ACTIVE`, and never after a network failure.
- `sabre-client/testing`, a separate entry point that is not part of the main bundle:
  `createQueueFake` returns a `fetch` that answers like Sabre's sessions and queues, for testing
  queue logic without the network. `queueFixtures` holds anonymized production responses.
- Web Standard APIs only: runs on Node.js `>=22.12` and on server-side edge runtimes.
  ESM-only build.

### Removed

- The whole `0.2.4` API. There is no compatibility layer.

[Unreleased]: https://github.com/CarlosIvanSoto/sabre/compare/v0.11.0...HEAD
[0.11.0]: https://github.com/CarlosIvanSoto/sabre/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/CarlosIvanSoto/sabre/compare/v0.9.3...v0.10.0
[0.9.3]: https://github.com/CarlosIvanSoto/sabre/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/CarlosIvanSoto/sabre/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/CarlosIvanSoto/sabre/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/CarlosIvanSoto/sabre/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/CarlosIvanSoto/sabre/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/CarlosIvanSoto/sabre/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/CarlosIvanSoto/sabre/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/CarlosIvanSoto/sabre/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/CarlosIvanSoto/sabre/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/CarlosIvanSoto/sabre/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/CarlosIvanSoto/sabre/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/CarlosIvanSoto/sabre/releases/tag/v0.3.0

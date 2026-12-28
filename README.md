# sabre-client: TypeScript SDK for Sabre GDS (REST + SOAP)

One typed client for the Sabre REST and SOAP APIs: air shopping, revalidation, booking, seat maps, ticketing, stateful SOAP sessions, queues and PNR history.
One set of credentials, managed OAuth, typed errors and only Web Standard APIs (Node.js `>=22.12`, ESM).

```sh
npm install sabre-client
```

```ts
import { Sabre, SabreLegacy, buildCredentials } from 'sabre-client';

const credentials = buildCredentials({
  user: process.env.SABRE_USERNAME!,
  pcc: process.env.SABRE_PCC!,
  password: process.env.SABRE_PASSWORD!,
  clientId: process.env.SABRE_CLIENT_ID!,
  clientSecret: process.env.SABRE_CLIENT_SECRET!,
});

// REST: read a booking
const sabre = new Sabre({ environment: 'sandbox', credentials });
const booking = await sabre.booking.get({ confirmationId: 'ABC123' });

// SOAP: count the PNRs in each queue, inside a session that opens and closes itself
const legacy = new SabreLegacy({ environment: 'sandbox', credentials });
const counts = await legacy.withSession((session) => session.queue.count());
```

[Leer en español](./README.es.md)

> **Independent project.** `sabre-client` is not an official Sabre product and is not
> affiliated with or endorsed by Sabre. Sabre is a trademark of its owner.

> **`0.3.0` is a complete rewrite, not an incremental update to `0.2.4`.**
> It is built on a different architecture (a `Sabre` REST client with a managed
> `AuthManager`, a typed error hierarchy, injectable logging with mandatory redaction, and
> runtime-agnostic Web Standard APIs). Code written against `0.2.4` will not work unchanged.
> Older versions stay published as they are.

## Status

From `0.11.0`, new versions go to the `next` dist-tag first, while they are tested; `latest` stays on `0.9.3`.
It covers Tier 1 and Tier 2 of the Air Booking flow over REST, Tier 3 (SOAP sessions and queues)
and Tier 4: queue activity, PNR history, the `S` message queue, `selection` in `list` and
`onRawRequest`, plus the queue filters of `0.6.0`. `0.7.0` adds ticket issuance and void
([Issuing and voiding tickets](#issuing-and-voiding-tickets)), the day's sales report
([Daily sales](#daily-sales)) and a REST fake of bookings and ticketing in
`sabre-client/testing`. It has one breaking change, in the void (see
[Upgrading from 0.6](#upgrading-from-06)). `0.8.0` adds the PNR search by update date
([Searching PNRs by update date](#searching-pnrs-by-update-date)) and its fake, with no breaking
changes. `0.9.0` adds `session.reservation.confirmAirSegments` and `removeAirSegments`
([Confirming a schedule change](#confirming-a-schedule-change)) and their fake, also with no
breaking changes. `0.9.1` adds the `seats` of `session.reservation.history` and the package metadata and this
README. `0.10.0` adds `sabre.tickets.void`
([Voiding without cancelling](#voiding-without-cancelling)) and its fake, and several cases of an
issuance, a void or a PNR update that may or may not have happened now throw
`SabreUncertainOutcomeError`: see [Upgrading from 0.9](#upgrading-from-09). `0.11.0` takes in the
breaking changes known before `1.0.0`: a default timeout of 80 s per HTTP attempt, 12 exports removed
or renamed, and the SDK's messages in English. It also adds `isSabreError`, and the fake covers the
flow from the search to the void. See [Upgrading from 0.10](#upgrading-from-010) and the
[CHANGELOG](./CHANGELOG.md).

```sh
npm install sabre-client@next   # the version under test
npm install sabre-client        # 0.9.3
```

The package is still `0.x`: a minor version may include breaking changes, and the
[CHANGELOG](./CHANGELOG.md) marks them. See [Version policy](#version-policy).

### Upgrading from 0.10

If you come from `0.9.3` or earlier, read [Upgrading from 0.9](#upgrading-from-09) too, and any older
section that applies: each one covers only its own step.

| What changes | It affects you if |
| - | - |
| [80 s timeout per attempt](#80-s-timeout-per-attempt) | You make calls without a `signal`, or some call takes longer than 80 s |
| [Removed and renamed exports](#removed-and-renamed-exports) | You import one of the 12 names in the table |
| [Messages in English](#messages-in-english) | You compare the text of an error, a warning or a log |
| [`leaks()` values in English](#leaks-values-in-english) | You compare what `leaks()` returns |
| [Your own `fetch` and the fake](#your-own-fetch-and-the-fake) | You pass a `fetch`, or test with `sabre-client/testing` |

TypeScript finds the removed exports, the new `QueueFakeCommand` values and `QueueFake.ticketing` in
the fake and, in typed code, the `leaks()` values, but not the changes in behavior. In JavaScript,
importing one of the four removed constants fails when the module loads.

#### 80 s timeout per attempt

Every HTTP attempt now times out after 80 s, over REST and SOAP. Up to `0.10`, a request without a
`signal` waited forever. If something of yours takes longer (a slow host command, for example), raise
`timeoutInMs` in that call or in the client:

```ts
// 0.10: waited as long as it took
await session.command(entry);

// 0.11: 80 s by default; this call can take up to 3 minutes
await session.command(entry, { timeoutInMs: 180_000 });

// The old behavior, in the whole client
const sabre = new Sabre({ environment, credentials, timeoutInMs: Infinity });
```

A timeout is not always the same error, so check what your `catch` does:

- **A REST read** is retried and then throws `SabreGatewayError`. With the defaults, one that always
  hangs takes up to 323.5 s to fail.
- **A read in a SOAP session** throws `SabreGatewayError` at the first timeout, and the session may not
  work for the next call: close it and open another one.
- **Opening a session** (`openSession`, `withSession`) that times out throws `SabreGatewayError` with
  `retryable: false`. Sabre may have opened it, and it cannot be closed: it counts towards the limit
  of 50 until it expires. Do not reopen in a loop.
- **An issuance, a void or a PNR update** (`tickets.fulfill`, `tickets.void`, `booking.cancel` with
  `VOID`, and the update step of `reservation.confirmAirSegments` and `removeAirSegments`) throws
  `SabreUncertainOutcomeError` with `reason: 'TRANSPORT'`. Verify before retrying.
- **Any other write**, such as `booking.create` or `queue.place`, throws `SabreGatewayError` with
  `retryable: false`. Sabre may have done it: check before repeating it.

[Timeouts](#timeouts) has the whole table.

#### Removed and renamed exports

| Before | Use instead |
| - | - |
| `Ref` | `DescriptorRef`, the same type |
| `RawFulfillTicketsResponse` | `FulfillTicketsResponse`; for the raw `body`, your own type |
| `RawVoidTicketsResponse` | `VoidTicketsResponse`; for the raw `body`, your own type |
| `RawSeatAvailabilityRs` | `GetSeatsResponse`; for the raw `body`, your own type |
| `BookingResponseError`, `CreateBookingResponseError`, `SeatAvailabilityIssue` | `SabreBusinessError` and `SabreWarning`; for the raw `body`, your own type |
| `PricedSeat` | No replacement: it was internal data of `buildBookingFlightDetails` |
| `UPDATE_RESERVATION_SERVICE` | `'updateReservation'` |
| `CONFIRM_AIR_SEGMENTS_OPERATION` | `'reservation.confirmAirSegments'` |
| `REMOVE_AIR_SEGMENTS_OPERATION` | `'reservation.removeAirSegments'` |
| `TRIP_SEARCH_MAX_ITEMS` | Leave out `maxItems` to ask for the maximum |

If you read the raw response, declare only the fields you use:

```ts
// 0.10
import type { RawFulfillTicketsResponse } from 'sabre-client';
await sabre.tickets.fulfill(request, {
  onRawResponse: ({ body }) => save(body as RawFulfillTicketsResponse),
});
```

```ts
// 0.11
interface FulfillBody {
  tickets?: Array<{ number?: string }>;
  errors?: Array<{ type?: string }>;
}
await sabre.tickets.fulfill(request, {
  onRawResponse: ({ body }) => save(body as FulfillBody),
});
```

#### Messages in English

The messages of the SDK's errors and warnings, and its log texts, were in Spanish and are now in
English. The classes, `code`, `reason`, the names of the logger events and the texts that come from
Sabre stay the same. Do not compare messages, which can change in any version:

```ts
try {
  await sabre.booking.get({ confirmationId });
} catch (error) {
  // 0.10, no longer matches: error.message.includes('fallo de red')
  // 0.11, in a REST read: a network failure, a timeout, a 5xx…
  if (error instanceof SabreGatewayError && error.retryable) scheduleRetry();
  else throw error;
}
```

A `SabreGatewayError` from a network failure or a timeout has no `status`, but that alone does not
identify it: an unrecognized response in `reporting.dailySalesSummary` or
`reservation.searchByUpdateDate` has no `status` either.

#### `leaks()` values in English

`'secreto'` is now `'secret'`, `'localizador'` is `'locator'`, `'nombre'` is `'name'` and
`'línea del PNR'` is `'pnrLine'`. `'token'` stays the same. If you only check that the list is empty,
there is nothing to change.

```ts
// 0.10: anonymizer.leaks(text).includes('secreto')
const hasSecret = anonymizer.leaks(text).includes('secret');
```

#### Your own `fetch` and the fake

- **A custom `fetch` always receives a `signal`**, also when the call has none (unless `timeoutInMs`
  is `Infinity`), and it is never the one you passed: it is one of the SDK's, which aborts with yours
  (same `reason`) or with the timeout. A test that compares the exact options of `fetch`, or the
  identity of the `signal`, has to change.
- **An abort of your `signal` rejects the call right away**, even if your `fetch` ignores it. That
  `fetch` may still be running when you get the error.
- **In the fake, `booking.get` returns the flights and seats you sent to `booking.create`**, with
  `startDate` on the first departure. If a test expects `XX100`, `XX101`…, change it to the flights
  it books. The bookings seeded in `bookings` stay the same.
- **`QueueFakeCommand` has three new values**: `bargainFinderMax`, `revalidateItinerary` and
  `getSeats`. An exhaustive `switch` over it stops compiling until you add them. An object of your
  own typed as `QueueFake` also needs the new `ticketing` member.

### Upgrading from 0.9

- **More cases are uncertain.** `tickets.fulfill`, `tickets.void` and `booking.cancel` with
  `flightTicketOperation: 'VOID'` throw `SabreUncertainOutcomeError`, instead of a raw error, a
  `SabreBusinessError`, a `SabreGatewayError` or a success, when Sabre may have issued or voided:
  an abort or a timeout of your `signal` after the request was sent (`ABORTED`), a connection cut
  while reading (`TRANSPORT`), any `5xx`, a gateway `4xx` other than `400`, `401`, `403` and `429`,
  and a `200` that does not settle it (`UNPARSEABLE`, `PARTIALLY_APPLIED`). `reservation.confirmAirSegments`
  and `removeAirSegments` do the same with any error after the update was sent. If you catch
  `TimeoutError`, `SabreBusinessError` or `SabreGatewayError` around these calls, catch
  `SabreUncertainOutcomeError` too, and verify before retrying (see [Voiding](#voiding)).
- **A gateway `429` in these calls has `retryable: false`.** The SDK never retried it, but code
  that read `retryable` could have issued or voided again.

### Upgrading from 0.6

- **A void that may not have happened throws.** With `flightTicketOperation: 'VOID'`,
  `booking.cancel` no longer returns `END_TRANSACTION_PROBLEM` as a warning: it throws
  `SabreUncertainOutcomeError`, and so do a network failure, a `5xx`, an unreadable body and an
  abort after the request was sent. Catch it and check with `sabre.booking.get` before retrying
  (see [Voiding](#voiding)). A cancel without `VOID` is unchanged.

### Upgrading from 0.4

- **`pcc` is no longer in the config.** Passing it to `new Sabre` or `new SabreLegacy` is a type
  error, and in JavaScript it is ignored. The PCC you authenticate with goes in `credentials`
  (see [Credentials](#credentials)); another PCC goes per operation, as `targetPcc` in REST or
  `pcc` in the queue operations.
- **`QueueRef` can be a `string`.** An alphabetic queue like `'S'` is `'S'`, and `count` and
  `place` return it that way instead of `{ name: 'S' }`. Code that does
  `typeof q === 'number' ? … : q.name` must handle the `string` case.
- **A `QueueStep` that is not done has a `kind`.** Check `step.kind === 'pnr'` before reading
  `step.item`; `kind: 'message'` carries a message of the `S` queue.

Tier 1 covers the core Air Booking flow over REST:

| Step | Service | Method |
| - | - | - |
| Authentication | OAuth Token Create v3 / v2 | automatic |
| Shopping | Bargain Finder Max v5 | `sabre.air.bargainFinderMax` |
| Revalidation | Revalidate Itinerary v5 | `sabre.air.revalidateItinerary` |
| Booking | Create Booking (Booking Management API v1, ATPCO by `flightDetails`) | `sabre.booking.create` |
| Booking management | Get Booking and Cancel Booking (Booking Management API v1) | `sabre.booking.get`, `sabre.booking.cancel` |

Ticketing (flow W4, `0.7.0`):

| Step | Service | Method |
| - | - | - |
| Issuance | Fulfill Flight Tickets (Booking Management API v1) | `sabre.tickets.fulfill` |
| Verification | Get Booking | `sabre.tickets.verify` |
| Void, and cancel the booking | Cancel Booking with `flightTicketOperation: 'VOID'` | `sabre.booking.cancel` |
| Void, and keep the booking | Void Flight Tickets (Booking Management API v1) | `sabre.tickets.void` |

Tier 2 adds seat selection:

| Step | Service | Method |
| - | - | - |
| Seat map | Get Seats v3 (`byReservationPayload` and `byPnrLocator`) | `sabre.air.getSeats` |

Tier 3 adds the `SabreLegacy` SOAP client, with a stateful session and Queue Management (see
[SOAP sessions and queues](#soap-sessions-and-queues-sabrelegacy)):

| Step | Service | Method |
| - | - | - |
| Session | `SessionCreateRQ` 2.0.0 / 1.0.0, `OTA_PingRQ`, `SessionCloseRQ` | `legacy.withSession`, `legacy.openSession` |
| Queues | Get Queue Count, Get Queue Activity, Access Queue, Place Queue Message | `session.queue.count`, `activity`, `list`, `access`, `ignore`, `remove`, `place`, `exit`, `process` |
| Queue paragraph | — (pure function) | `parseQueueParagraph`, `parseQueuePlaceRemark`, `resolveHostDate` |
| PNR history | `TravelItineraryHistoryLLSRQ` 2.4.0 | `session.reservation.history` |
| PNR search by update date | `Trip_SearchRQ` 4.5.0 (Search For Itineraries, `0.8.0`) | `session.reservation.searchByUpdateDate` |
| Confirm a schedule change | `GetReservationRQ` / `UpdateReservationRQ` 1.19.0 (`CONFIRM-ALL`, `ProductUpdate op="D"`), `IgnoreTransactionLLSRQ` 2.0.0 | `session.reservation.confirmAirSegments`, `removeAirSegments` |
| Host commands | `SabreCommandLLSRQ` 2.0.0 | `session.command` |
| Daily sales | `TKT_TravelAgencyReportsRQ` / `DailySalesSummaryRQ` 1.2.2 (the DQB «Summary») | `session.reporting.dailySalesSummary` |

Planned after `0.5.0`: Get Ancillaries (NDC only).

## Requirements

- Node.js `>=22.12`, or a server-side edge runtime with `fetch` and `crypto.subtle`
  (Cloudflare Workers, Vercel Edge Functions, Deno Deploy). The package uses only Web
  Standard APIs.
- ESM only.
- **Never run it in a browser.** Your Sabre credentials would be exposed to anyone with
  devtools. The utilities that need no credentials, such as `sabreCommandLength`, `isMessageQueue` or
  `parseQueueParagraph`, are fine there: bundlers leave out the rest of the SDK.

## Version policy

- **Today the package is `0.x`.** `1.0.0` is not released yet, and until it is, a minor version
  may include breaking changes. The [CHANGELOG](./CHANGELOG.md) marks them with **BREAKING**, or
  with **Behavior change** when a new behavior can break code that relied on the old one.
- **SemVer from `1.0.0`.** From that version on, the package follows
  [Semantic Versioning](https://semver.org/spec/v2.0.0.html): a breaking change needs a new major
  version.
- **Node.js.** The minimum is `>=22.12`. Dropping a Node.js version that has reached end of life
  is not treated as a breaking change and may ship in a minor version.
- **Deprecation.** A method or type that is going away is marked `@deprecated` in a `1.x` version
  and is not removed until the next major.
- **ESM only.** There is no CommonJS build.
- **TypeScript.** The `sabre-client/testing` and `sabre-client/anonymize` subpaths need
  `moduleResolution` set to `node16`, `nodenext` or `bundler`. `node10` (also written `node`) is
  not supported for them.

## Configuration

The SDK never reads environment variables. Pass the configuration explicitly:

```ts
import { Sabre } from 'sabre-client';

const sabre = new Sabre({
  environment: 'sandbox', // 'sandbox' (CERT) or 'production'
  credentials: {
    clientId: process.env.SABRE_CLIENT_ID!,
    clientSecret: process.env.SABRE_CLIENT_SECRET!,
    username: '<user>-<PCC>-AA', // EPR username, already built (see Credentials below)
    password: process.env.SABRE_PASSWORD!,
  },
});
```

| Option | Default | Description |
| - | - | - |
| `environment` | required | `'sandbox'` → `api.cert.platform.sabre.com`, `'production'` → `api.platform.sabre.com` |
| `authVersion` | `'v3'` | OAuth Token Create version. `'v3'` needs `clientId`, `clientSecret`, `username` and `password`; `'v2'` only needs the EPR `username` (`V1:<user>:<PCC>:AA`) and `password` |
| `credentials` | required | See above |
| `logger` | none | Any object with `debug`, `info`, `warn` and `error` (see [Logging](#logging)) |
| `retry` | `{ maxRetries: 3, baseDelayMs: 500 }` | Client-wide retry policy; every request can override it |
| `timeoutInMs` | `80000` | Timeout of each HTTP attempt, in milliseconds; every request can override it, and `Infinity` disables it (see [Timeouts](#timeouts)) |
| `fetch` | global `fetch` | Custom `fetch` (proxies, tests, other runtimes) |
| `tokenStore` | in-memory only | Shares the token between processes (see [Token reuse](#token-reuse)) |

### Credentials

There is **one set of credentials** for REST and SOAP: the same `credentials` object works for
`Sabre` and for `SabreLegacy`. It holds the EPR user, its PCC and domain, the EPR password and,
optionally, the app's `clientId`/`clientSecret`. The OAuth version only changes how the EPR
`username` is written: `<user>-<PCC>-<domain>` (v3) or `V1:<user>:<PCC>:<domain>` (v2).

`buildCredentials` builds that object from the parts, so you don't have to know either format.
It does not read environment variables and throws a `TypeError` on invalid input:

```ts
import { Sabre, SabreLegacy, buildCredentials } from 'sabre-client';

const credentials = buildCredentials({
  authVersion: 'v3', // default; 'v2' → `V1:<user>:<PCC>:<domain>`
  user: process.env.SABRE_USERNAME!, // the EPR user alone
  pcc: process.env.SABRE_PCC!, // the PCC the EPR belongs to
  domain: process.env.SABRE_DOMAIN || undefined, // 'AA' by default
  password: process.env.SABRE_PASSWORD!,
  clientId: process.env.SABRE_CLIENT_ID!, // required with v3; with v2, both or neither
  clientSecret: process.env.SABRE_CLIENT_SECRET!,
});

const sabre = new Sabre({ environment: 'sandbox', credentials });
const legacy = new SabreLegacy({ environment: 'sandbox', credentials });
```

The object that `buildCredentials` returns carries its `authVersion`, so the config does not
need to repeat it: with `authVersion: 'v2'` in `buildCredentials`, `{ environment, credentials }`
is already a v2 config. If you pass `authVersion` in the config too, it must match, or the client
throws a `TypeError`. Credentials you build by hand have no `authVersion`, so with v2 the config
still needs `authVersion: 'v2'`. If the version is only known at runtime (for example, read
from an environment variable into a `BuildCredentialsOptions`), the result of `buildCredentials`
can still go straight into the config, with no `authVersion` there.

The PCC in the credentials is the one you authenticate with. Working in another PCC is not a
second set of credentials: pass it per operation, as `targetPcc` in `booking.create`, `get` and
`cancel`, or as `pcc` in the queue operations.

### Authentication

You never request a token yourself. The client gets one on the first call, caches it, renews
it about an hour before it expires, and shares a single in-flight request between concurrent
calls. If Sabre rejects a token with `401`, the client gets a new one and retries that request
once.

## Booking a flight

The full Tier 1 flow: search, revalidate the chosen itinerary, and book it.

```ts
import { Sabre, buildRevalidateItineraryRequest, buildBookingFlightDetails } from 'sabre-client';

const sabre = new Sabre({ environment: 'sandbox', credentials });

// 1. Search with Bargain Finder Max. The request is the body Sabre documents.
const search = {
  OTA_AirLowFareSearchRQ: {
    Version: '5',
    POS: { Source: [{ PseudoCityCode: 'XXXX', RequestorID: { Type: '1', ID: '1', CompanyName: { Code: 'TN' } } }] },
    OriginDestinationInformation: [
      { DepartureDateTime: '2026-12-01T10:00:00', OriginLocation: { LocationCode: 'DFW' }, DestinationLocation: { LocationCode: 'LAX' } },
    ],
    TravelerInfoSummary: { AirTravelerAvail: [{ PassengerTypeQuantity: [{ Code: 'ADT', Quantity: 1 }] }] },
    TPA_Extensions: { IntelliSellTransaction: { RequestType: { Name: '50ITINS' } } },
  },
};
const found = await sabre.air.bargainFinderMax(search);

// Responses come with references already resolved: every itinerary has its legs,
// schedules and fares inline, no `ref` lookups needed.
const group = found.itineraryGroups[0]!;
const itinerary = group.itineraries[0]!;

// 2. Revalidate the chosen itinerary (availability and price, no inventory held).
const revalidated = await sabre.air.revalidateItinerary(
  buildRevalidateItineraryRequest({ search, group, itinerary }),
);
const confirmedGroup = revalidated.itineraryGroups[0]!;
const confirmed = confirmedGroup.itineraries[0]!;

// 3. Book it through the ATPCO path (`flightDetails`).
const booking = await sabre.booking.create({
  flightDetails: buildBookingFlightDetails({ group: confirmedGroup, itinerary: confirmed }),
  travelers: [{ givenName: 'JANE', surname: 'DOE', passengerCode: 'ADT' }],
  contactInfo: { emails: ['jane@example.com'], phones: ['5550000000'] },
});

console.log(booking.confirmationId); // PNR locator
```

`buildBookingFlightDetails` maps the revalidated itinerary to the `flightDetails` block of
Create Booking. That mapping is not documented by Sabre and has not been checked against a
real sandbox booking yet, so review the request before you rely on it.

`sabre.booking.create` is **never retried automatically**, because it is not idempotent. If
Sabre creates the booking with warnings or non-fatal errors, the call does not throw. Check
`booking.warnings` and `booking.errors`.

`sabre.booking.get` reads a booking by `confirmationId`. Unlike Create Booking, the response
has the booking fields at the top level (`bookingId`, `flights`, `travelers`, …), as Sabre
defines it. Use `returnOnly` to ask only for the sections you need, which also makes the call
faster. The result also carries `respondedAt`, Sabre's `timestamp` in ISO 8601 (UTC unless
Sabre sends an explicit zone), when Sabre sends one in a recognized format:

```ts
const pnr = await sabre.booking.get({
  confirmationId: booking.confirmationId,
  returnOnly: ['FLIGHTS', 'TRAVELERS'],
});
```

It throws `SabreBusinessError` only when there is no booking (for example
`BOOKING_NOT_FOUND`). If the booking exists, partial problems come back in `pnr.warnings`
and `pnr.errors`; an unticketed booking usually carries a `RESOURCE_UNAVAILABLE` warning
because it has no fare rules yet. It is a read, so transient failures are retried.

`sabre.booking.cancel` cancels the whole booking (`cancelAll: true`) or specific items by the
`itemId` that `get` returns:

```ts
await sabre.booking.cancel({ confirmationId: booking.confirmationId, cancelAll: true });
await sabre.booking.cancel({ confirmationId: pnr.bookingId, flights: [{ itemId: '2' }] });
```

Like `create`, it is **never retried automatically**. Combinations that Sabre always rejects
(`cancelAll` together with item lists, no `cancelAll` and no list, `offerItemId` together with
`flightTicketOperation`) throw a `TypeError` before any request is sent. If Sabre answers
`NO_ITEMS_CANCELLED`, the call throws `SabreBusinessError` even though Sabre sends it as a
warning, because nothing was cancelled; the errors that explain why are in `error.errors`.
Without `VOID`, an `END_TRANSACTION_PROBLEM` warning means the confirmation is still pending:
check the result with `sabre.booking.get`. With `VOID` it throws instead: see
[Voiding](#voiding).

Every request accepts an `AbortSignal` and its own `timeoutInMs` (see [Timeouts](#timeouts)).
Shopping calls also accept a per-request retry policy:

```ts
await sabre.air.bargainFinderMax(search, { signal, timeoutInMs: 30_000, retry: { maxRetries: 1 } });
```

## Issuing and voiding tickets

`sabre.tickets.fulfill` issues the tickets (and EMDs) of a booking with its stored price quote
(Fulfill Flight Tickets). **It moves money and is never retried**, not even after a network
failure; passing `retry.maxRetries` other than 0 throws a `TypeError` without calling Sabre.

```ts
import { SabreUncertainOutcomeError } from 'sabre-client';

const before = await sabre.booking.get({ confirmationId });
const knownTickets = (before.flightTickets ?? []).map((ticket) => ticket.number);

try {
  const issued = await sabre.tickets.fulfill({
    confirmationId,
    fulfillments: [{ payment: { primaryFormOfPayment: 1 }, ticketingQualifiers: { commissionPercentage: '0.00' } }],
    formsOfPayment: [{ type: 'CASH' }],
    designatePrinters: [{ profileNumber: 1 }],
  });
  if (issued.status === 'partial') {
    // Some tickets were issued and some are missing: store these and verify before completing.
  }
} catch (error) {
  if (!(error instanceof SabreUncertainOutcomeError)) throw error; // not issued
  const check = await sabre.tickets.verify({
    confirmationId,
    knownTickets,
    expectedTickets: error.tickets.map((ticket) => ticket.number),
  });
  // check.status: 'issued' | 'notCommitted' | 'notFound'
}
```

The SDK sends `acceptPriceChanges: false` and `priceQuoteExpirationMethod: 'Quit'` unless you
pass other values: an automatic issuance never pays a price nobody saw. With a new price, Sabre
answers `PRICE_MISMATCH`.

There are four outcomes:

| Outcome | What you get | What to do |
| - | - | - |
| Issued | `status: 'issued'`: there are tickets, none of them with `isCommitted: false`, and nothing is reported as missing. `isCommitted` may not come outside ATPCO (e.g. NDC) | Store `tickets` |
| Partial | `status: 'partial'`: some tickets, and `PARTIAL_FULFILLMENT` or an error | Store the issued ones and verify before completing |
| Not issued | `SabreBusinessError` (`PRICE_MISMATCH`, `BOOKING_FULFILLED`…) or `SabreGatewayError` (400, 401, 403, 429) | Fix the cause; nothing was issued |
| Uncertain | `SabreUncertainOutcomeError`, with `reason`, `confirmationId`, `tickets` and `cause` | Verify with `tickets.verify` before thinking of retrying |

> [!WARNING]
> **`partial` is not a complete issuance**: some passengers have no ticket. Do not issue again
> blindly: the tickets that were issued are real, and a second fulfill can give
> `BOOKING_FULFILLED` or issue twice. Verify first.

- **Uncertain** covers `UNABLE_TO_RETRIEVE_TICKETS`, `FULFILLMENT_NOT_CONFIRMED`,
  `INTERNAL_SERVER_TIMEOUT` (unless Sabre says no new tickets were issued),
  `DOWNLINE_SERVICE_ERROR`, `PAYMENT_CARD_ISSUE`, a network failure or the SDK's
  [timeout](#timeouts) (both `TRANSPORT`), a `5xx`, any other gateway
  `4xx` (`404`, `408`, `409`, `499`…: `reason: 'UNPARSEABLE'`, with the `SabreGatewayError` in
  `cause`), an unreadable or cut-off body, and an abort after the request was sent (`ABORTED`,
  with the signal's reason in `cause`: the `AbortError`, the `TimeoutError` of
  `AbortSignal.timeout(ms)` or your own). An abort before sending propagates as is, and so does a
  `5xx` or a network failure of the token request when the fulfill was never sent: nothing was
  issued.
- A `429` from Fulfill comes with `retryable: false`, like every rejection here: issuing is never
  retried automatically. A `429` of the token request, when the fulfill was never sent, keeps
  `retryable: true`.
- With `reason: 'NOT_COMMITTED'`, `tickets` holds the tickets Sabre returned with
  `isCommitted: false`. **Those tickets exist**, even if the PNR does not show them yet: do not
  issue again.
- PCC configuration errors (commission, printer, Secure Flight) come as `DOWNLINE_SERVICE_ERROR`
  and are treated as uncertain (CERT).
- `BOOKING_FULFILLED` means the booking already has tickets, **not** that they are from this
  issuance: verify.

`sabre.tickets.verify` reads the booking with Get Booking and never issues. It looks at each
ticket's `ticketStatusCode` (`TE`, `ME` or `TO` are live, `TV` is voided), not at `isTicketed`,
which stays `true` after a void:

- `issued`: there are new live tickets (outside `knownTickets`), and every `expectedTickets` is
  there.
- `notCommitted`: some `expectedTickets` are missing from the PNR (a ghost ticket). They are
  issued: do not issue again.
- `notFound`: no new live ticket. **It does not prove nothing was issued**: saving to the PNR can
  take a while. Wait and verify again, and in production check the day's sales too
  ([Daily sales](#daily-sales), by `pnrLocator`) before retrying.

With `targetPcc` in `fulfill`, pass the same `targetPcc` to `verify`.

### Voiding

To void and cancel the booking, use `sabre.booking.cancel` with `flightTicketOperation: 'VOID'`; to
void and keep the booking, [`sabre.tickets.void`](#voiding-without-cancelling). With `cancelAll`
and `HALT_ON_ERROR`, one call voids the tickets and cancels the booking, and `voidedTickets`
holds the voided numbers (CERT):

```ts
const result = await sabre.booking.cancel({
  confirmationId,
  cancelAll: true,
  flightTicketOperation: 'VOID',
  errorHandlingPolicy: 'HALT_ON_ERROR',
});
result.voidedTickets; // ['0060000000001']
```

- **A void cannot be undone.** A network failure, a `5xx`, a gateway `4xx` other than `400`,
  `401`, `403` and `429` (`404`, `408`, `409`, `499`…: `reason: 'UNPARSEABLE'`), an unreadable or
  cut-off body, an abort or a timeout after the request was sent, and a `200` that does not settle
  it (below) throw `SabreUncertainOutcomeError` (`operation: 'booking.cancel'`): it is not known
  whether the tickets were voided. `400`, `401`, `403` and `429` throw `SabreGatewayError` with
  `retryable: false`: nothing was voided. Check with `sabre.booking.get` before retrying: in `flightTickets`, a voided ticket
  has `ticketStatusCode: 'TV'`. Do not use `tickets.verify`, which tells whether a ticket was
  issued.
- A `200` does not settle the void in these cases:
  - `END_TRANSACTION_PROBLEM` or `INTERNAL_SERVER_TIMEOUT`, alone or with another error. Any
    Sabre error goes in `cause` as a `SabreBusinessError`;
  - an error together with `voidedTickets`: `PARTIALLY_APPLIED`. **The tickets in `tickets` are
    voided**, and the error is in `cause`;
  - no `voidedTickets` and anything that is not a rejection (next point):
    `DOWNLINE_SERVICE_ERROR` with its own `reason`, and the rest `UNPARSEABLE`, with the Sabre
    error in `cause` if there is one. This covers `UNABLE_TO_VOID_TICKET` alone (other tickets in
    the booking may be voided), an empty `200` and one with only warnings.
- Without `voidedTickets`, a `200` is a rejection (`SabreBusinessError`, nothing was voided) only
  if Sabre says it did nothing (`NO_ITEMS_CANCELLED`, `NO_TICKETS_VOIDED`) or if every error has
  category `BAD_REQUEST` or `RESOURCE_NOT_FOUND`. Warnings count too, because Sabre also reports
  failures that way: next to a validation error, any warning but `CLOSE_SESSION_WARNING` makes it
  uncertain. So does anything unreadable in `errors` or `voidedTickets`. `SYSTEM_SLOW_DOWN` is
  **always** uncertain, even with `NO_ITEMS_CANCELLED`: Sabre says the operation may be partially
  completed.
- If the token request fails and the void was never sent, the original error is thrown
  (`SabreGatewayError`, for example), not an uncertain one. The same goes for `tickets.fulfill`.
- **Check `warnings` even if it does not throw.** `voidedTickets` together with a warning is
  returned as a success, and some tickets may still be live: `voidedTickets` lists only the voided
  ones. Look for `UNABLE_TO_VOID_TICKET`, with `errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL'`, and
  `DOWNLINE_SERVICE_ERROR`, with any policy.
- **In `booking.cancel`, `SabreUncertainOutcomeError` only comes with
  `flightTicketOperation: 'VOID'`.** A cancel without
  `VOID` behaves as before: `END_TRANSACTION_PROBLEM` arrives as a `SabreWarning` in `warnings`, a
  `5xx` or a network failure throws `SabreGatewayError`, and an abort throws the `AbortError` as
  is, all without an automatic retry. Such a cancel may still have gone through: treat those cases
  as uncertain and check with `booking.get` before retrying. Repeating a cancel on a booking that
  is already empty throws `NO_ITEMS_CANCELLED`.
- `VOID` on a booking without tickets throws `NO_ITEMS_CANCELLED` with `UNABLE_TO_VOID_TICKET`
  and **cancels nothing**. For a booking that was never issued, cancel without `VOID`.
- A voided sale stays in the day's sales as a `SALE` with `documentStatusCode: 'V'`, and does not
  count in `totals` (CERT).

#### Voiding without cancelling

`sabre.tickets.void` (Void Flight Tickets) voids tickets and **leaves the booking alive**, so you can
issue again on the same PNR. It takes `tickets` (1 to 12 different numbers, all from the same
booking) or `confirmationId` (every ticket of the booking), never both:

```ts
const result = await sabre.tickets.void({ tickets: ['0060000000001'], targetPcc });
result.status; // 'voided'
result.voidedTickets; // ['0060000000001']

const booking = await sabre.booking.get({ confirmationId });
booking.flightTickets?.[0]?.ticketStatusCode; // 'TV'; isTicketed is still true
```

- **It cannot be undone and is never retried.** Passing `retry.maxRetries` other than 0 throws a
  `TypeError` without calling Sabre, and so does sending `tickets` with `confirmationId` or a
  repeated ticket: two entries with the same 13 characters, even with a different `/NN` suffix.
- **Rejected, nothing was voided**: a `200` without `voidedTickets` throws `SabreBusinessError` by the
  same rule as `booking.cancel` above, plus one case: `UNABLE_TO_VOID_TICKET` when you asked for a
  **single ticket** by number. The usual one is `NO_TICKETS_VOIDED`, which Sabre sends as a warning;
  the cause is in `error.errors`.
- `status` is `'voided'` when every requested ticket was voided. It is `'partial'` only with
  `errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL'`, when some were not. Sabre may report them in
  `warnings` as `UNABLE_TO_VOID_TICKET`, or not at all: compare your list with `voidedTickets`.
- By `confirmationId` the SDK does not know how many tickets there were, so `'partial'` depends on
  that warning. If `warnings` has any other, `'voided'` does not confirm that none is missing: check
  with `booking.get`.
- The uncertain cases above, gateway `4xx` included, throw `SabreUncertainOutcomeError` with
  `operation: 'tickets.void'`, and so do these answers with HTTP 200. The `SabreBusinessError`, if
  any, is in `cause`:

  | Answer | `reason` |
  | --- | --- |
  | An error together with `voidedTickets` | `PARTIALLY_APPLIED`, with the voided ones in `tickets` |
  | Fewer tickets than requested, or an `UNABLE_TO_VOID_TICKET` warning together with `voidedTickets`, without `ALLOW_PARTIAL_CANCEL` | `PARTIALLY_APPLIED`, with the voided ones in `tickets` |
  | `END_TRANSACTION_PROBLEM` or `INTERNAL_SERVER_TIMEOUT`, even as a warning | That same one |
  | `SYSTEM_SLOW_DOWN`, even as a warning or with `NO_TICKETS_VOIDED` | `UNPARSEABLE`, or `PARTIALLY_APPLIED` with `voidedTickets` |
  | `DOWNLINE_SERVICE_ERROR` without `voidedTickets` | `DOWNLINE_SERVICE_ERROR` |
  | `UNABLE_TO_VOID_TICKET` without `voidedTickets`, by `confirmationId` or with several `tickets` | `UNPARSEABLE`: other tickets may be voided |
  | Anything else without `voidedTickets` that is not a rejection: empty, only warnings, unreadable or another error | `UNPARSEABLE` |

- When you void by `tickets`, the error's `confirmationId` is `''` and `requestedTickets` holds the
  tickets you asked for: use the locator you have.
- After **any** error, check each `ticketStatusCode` with `booking.get` before retrying.
- It does not void NDC tickets, and the PCC needs AUTO-END and AUTO-ER inactive.

## Choosing a seat

`sabre.air.getSeats` returns the seat map with availability and prices. It is one function
for both Get Seats endpoints: without `pnrLocator` it goes to `byReservationPayload` (before
booking), with `pnrLocator` it goes to `byPnrLocator` (an existing PNR).

Before booking, build the request from the revalidated itinerary with
`buildSeatAvailabilityRequest`, pick a seat, and pass it to `buildBookingFlightDetails`:

```ts
import { buildBookingFlightDetails, buildSeatAvailabilityRequest } from 'sabre-client';

// After step 2 of "Booking a flight": `confirmedGroup` and `confirmed`.
const seatMap = await sabre.air.getSeats(
  buildSeatAvailabilityRequest({ group: confirmedGroup, itinerary: confirmed, currencyCode: 'USD' }),
);

// seatMaps[].segmentRef is S1, S2, … in itinerary order. `occupationStatusCode: 'F'` is a free
// seat; one with `offerItemRefIds` may have a price (offerItems[].priceDefinitionRef →
// priceDefinitions[]). Here: the first free seat of the first flight with no offer item.
const rows = seatMap.response.seatMaps
  .filter((map) => map.segmentRef === 'S1')
  .flatMap((map) => map.cabinCompartments ?? [])
  .flatMap((cabin) => cabin.seatRows ?? []);
const seat = rows
  .flatMap((row) => row.seats.map((s) => ({ number: `${row.row}${s.column}`, ...s })))
  .find((s) => s.occupationStatusCode === 'F' && (s.offerItemRefIds ?? []).length === 0);

const booking = await sabre.booking.create({
  flightDetails: buildBookingFlightDetails({
    group: confirmedGroup,
    itinerary: confirmed,
    // Both indexes start at 1: first flight of the itinerary, first traveler.
    seats: seat === undefined ? [] : [{ segmentIndex: 1, travelerIndex: 1, number: seat.number }],
    seatAvailability: seatMap,
  }),
  travelers: [{ givenName: 'JANE', surname: 'DOE', passengerCode: 'ADT' }],
  contactInfo: { emails: ['jane@example.com'], phones: ['5550000000'] },
});
```

For a booking that already exists, ask by locator:

```ts
const pnrSeats = await sabre.air.getSeats({ pnrLocator: booking.confirmationId! });
```

Things to know:

- **Seats are booked by number, ATPCO only.** The seat goes to `flightDetails.flights[].seats[]`
  (`BookSeat`). `seatOffers` and the Get Seats `offerId` are NDC only and are not supported.
  `areaPreferences` and `changeOfGaugeSeats` are not supported by the helper either.
- **Prefer free seats.** It is not known what Sabre does with a chargeable seat requested by
  number through ATPCO. If you pass `seatAvailability` and the chosen seat has a price,
  `sabre.booking.create` logs a `sabre.booking.seat.priced` warning (segment, flight, seat,
  amount and currency, no passenger data) and books anyway.
- **Local validation.** A seat number that does not match `^[0-9]+[A-Z]$`, a `segmentIndex` or
  `travelerIndex` that does not exist, or a `pnrLocator` that is empty or mixed with payload
  fields (`segments`, `passengers`, `returnSeatMapsOnlyForSegmentRefs`) throws a `TypeError`
  before any request is sent.
- **Errors.** Get Seats has no published error catalog. `errors[]` without a seat map throws a
  non-retryable `SabreBusinessError`; with a seat map, errors and `warnings[]` come back in
  `seatMap.errors` and `seatMap.warnings`. Both endpoints are reads, so gateway `429`/`5xx`
  are retried.
- **`byPnrLocator` only reads PNRs from the PCC you authenticate with.** Its request has no
  `targetPcc`, unlike Create, Get and Cancel Booking. If the booking was created with
  `targetPcc` in another PCC, Sabre answers `502` with `Viewership is restricted for the PNR`,
  which surfaces as a `SabreGatewayError`.
- **What has been checked.** `byReservationPayload` was checked read-only in production, for
  a nonstop and a connection. Booking with a seat was checked in sandbox: the seat reaches the
  PNR and `sabre.booking.get` returns it in `flights[].seats[]`. `byPnrLocator` was checked in
  sandbox with a booking made in the PCC you authenticate with: it returns the map for the PNR's
  segments, with Sabre's own passenger and segment ids (`pnr_pax_1`, `segment_ancs_1`) instead
  of `P1` and `S1`. In sandbox neither endpoint reflects occupancy: every seat comes back as
  `F`, including the one the PNR holds. Prices arrive as numbers even though the spec says
  strings, so the types accept both.

## SOAP sessions and queues (`SabreLegacy`)

`SabreLegacy` is the client for Sabre's SOAP services. It takes the same `SabreConfig` as `Sabre`.
The session's user, PCC and domain come from `credentials.username`
(`V1:<user>:<PCC>:<domain>` or `<user>-<PCC>-<domain>`). The `SessionCreateRQ` version comes from
the credentials: 2.0.0 with `clientId` and `clientSecret`, 1.0.0 without them. Passing only one of
the two, or a `username` in neither format, throws a `TypeError` when the client is created.

```ts
import { SabreLegacy } from 'sabre-client';

const legacy = new SabreLegacy({
  environment: 'production',
  authVersion: 'v2',
  credentials: { username: 'V1:<user>:<PCC>:AA', password: process.env.SABRE_PASSWORD! },
});

const counts = await legacy.withSession((session) => session.queue.count());
```

### Sessions

- **`withSession(callback)` is the recommended form.** It opens a session, lends it to the
  callback and always closes it, also when the callback throws. It returns what the callback
  returns. If closing fails, it logs `sabre.session.closeFailed` and keeps the callback's result
  or error.
- **`openSession(options?)`** is for controlling the session's lifetime yourself. Close it with
  `try { … } finally { await session.close() }`. `close()` is idempotent. If the runtime has
  `Symbol.asyncDispose`, `await using` works too, but the types do not declare it.
- **A session is exclusive.** Sabre does not allow concurrent calls on one session, so a second
  call while another is in flight throws `TypeError: sabre-client: session busy` without calling
  the network. Calls after `close()` throw `session closed`.
- **Inactivity.** Sabre documents a 15-minute inactivity timeout (in production, sessions have
  lasted longer). `session.idleMs` is the
  time since Sabre last answered, and `session.ping()` resets it. With
  `openSession({ keepAlive: true })`, the SDK pings after 13 minutes of inactivity. It is off by
  default, because a timer does not survive between serverless or edge invocations.
- **No pool, and no automatic reopening.** Each `withSession` opens and closes one session. After
  a `SabreSessionError`, the session is unusable: later calls throw `session unusable` without
  calling the network, and `close()` resolves without calling it. The SDK does not reopen the
  session, because the queue cursor is already lost. Starting over is your decision.

### Host commands

`session.command(command, options?)` sends a Sabre host command (`SabreCommandLLSRQ` 2.0.0)
inside the session and returns the screen as text. **It is an escape hatch**, with no types and
no guarantees: the SDK does not parse the screen, and a command can change the PCC configuration
or issue tickets. There is no list of allowed or blocked commands.

```ts
const screen = await legacy.withSession((session) => session.command('W/PT¥*', { idempotent: true }));
// screen.text      → 'PSGR TYPE - ON' (as Sabre sends it, not trimmed)
// screen.warnings  → the stl:Warning entries, if any
// screen.messageId → eb:MessageId, for Sabre support
// screen.respondedAt → eb:Timestamp in UTC, e.g. '2026-11-06T17:34:16Z'
```

- **The command is sent as is.** In this service Sabre's `‡` separator is written `¥`
  (`W/PT‡*` in Sabre Red is `W/PT¥*` here); the SDK does not convert it.
- **The screen is not trimmed.** Host screens are aligned by column and can start with a space
  (` 17MAR  WED…`), so `text` is the content of `Response` as is. Trim it yourself if you need to.
- **Up to 1023 characters, counted as Sabre does:** `!`, `%`, `$`, `&`, `¥` and `§` count 2. A
  longer command throws a `TypeError` without calling the network (Sabre would answer
  `REQUEST EXCEEDED MAXIMUM LENGTH`).
- **Sabre blocks some commands on its own** (`SO`, `/@`, `¤¤`, per its whitelist), even though
  the SDK has no list of its own.
- **Some commands cost more.** `JR` and `WPNI` count as "Worldfare" searches.
- **Host masks** are answered with the first two characters of the mask.
- **Prefer a structured API.** Sabre asks not to use this service for what already has one: when
  the SDK has an operation for it, use that.
- **No retries by default**, because the SDK cannot tell a read from a change. Pass
  `{ idempotent: true }` for read-only commands and they follow the [retry policy](#retries).
- **80 s per attempt, like the rest of the SDK**, although Sabre allows up to 2 minutes. For a
  slower command, raise it in the call: `session.command(command, { timeoutInMs: 125_000 })`.
- **A host message is not an error.** `DUTY CODE 9 REQUIRED` or `FORMAT` come back in `text`. A
  SOAP fault or an `stl:Error` throws, like any other session call.
- Commands that need the same sign-in (`SI9` followed by `W/PT¥ON`) must run in the same session.
- The debug log (`sabre.session.command`) carries only the first token of the command, cut to 4
  characters (`W/PT`, `DC`, `*IM`), never the whole command or the screen. The full response is
  available through `onRawResponse`.

### PNR history

`session.reservation.history(locator, options?)` reads the PNR history (Get Itinerary History,
`TravelItineraryHistoryLLSRQ` 2.4.0, the host's `*H`), one entry per transaction:

```ts
const { transactions } = await legacy.withSession((session) => session.reservation.history('ABC123'));
// transactions[0] → { rph, createdAt: '2026-11-04T17:15', agent, agentDutyCode, pcc, aaaPcc,
//                     receivedFrom, flightSegments, seats, generalInfo, remarks, accounting }
```

- **Who, when and from where**: `createdAt` (with a year, no time zone), the agent's sine and duty
  code, the signing `pcc`, the AAA's `aaaPcc` and `receivedFrom`.
- **What changed, with its `action`**: `flightSegments` with their status at that moment
  (`AS` added, `XS` cancelled; dates without a year, as the host sends them), and SSR, ticketing,
  phones, names and emails as text in `generalInfo` (`A4S`, `A7`, `A9`, `AN`, `APE`…). Sabre does
  not publish the list of `action` values. Cars, hotels, rail, insurance and invoices are not
  typed: they stay in the raw response (`onRawResponse`).
- **Seats**: `seats` lists each transaction's `Item/Seats/Seat` (`[]` if there are none) with its
  `action` (seen: `A4G`, `X4G` and `X4G*`), `status` (two codes stuck together: `KKUN`, `NNSS`),
  `number`, `type` and the flight (`marketingAirline`, `flightNumber`, `bookingClass`, `origin`,
  `destination` and `departureDate`, `MM-DD`). In a schedule change they tell which seats were
  dropped or reassigned. The SDK does not interpret `action` or `status`: Sabre does not publish
  what they mean (nor the `*`). The passenger's name (`CustomerName`) is not typed.
- **An element without `@Action`** does not fail the response: the official sample sends
  `<GeneralInfo><Text>INVOICE</Text></GeneralInfo>`. A `GeneralInfo`, `Remark`, `FlightSegment` or
  `Seat` without it is kept with `action: ''`, and `warnings` gets one `SabreWarning` per kind of
  element (`code: 'HISTORY_ENTRY_WITHOUT_ACTION'`) with the count and the `rph`, never the text.
- **It carries passenger data** (names, phones, emails). The SDK never logs it.
- **It does not record queue placements**, neither the system's nor a manual `place` (CERT): for that, use
  `queue.list`/`access` or the `QUEUE_PLACE` remarks of Get Booking.
- **Call it outside a queue walk.** Inside a queue, Sabre rejects the history of another PNR with
  `NAK6 -NOT ALLOWED- FINISH OR IGNORE OTHER ACTIVITY`, a `SabreBusinessError` (CERT). The PNR in
  the AAA does not change, `queue.state` stays `'inside'`, and the walk goes on with `ignore`.
- It is a read: it is retried. A `locator` that is not 6 uppercase alphanumeric characters throws a
  `TypeError` without calling the network. A PNR that does not exist throws a `SabreBusinessError`
  (`service: 'itineraryHistory'`).

### Searching PNRs by update date

`session.reservation.searchByUpdateDate(request, options?)` (Search For Itineraries,
`Trip_SearchRQ` 4.5.0, view `TripSearchTN`) returns the locators of the PCC's PNRs that changed
in a time window. Creating a PNR, a remark, issuance and cancellation all count as changes (CERT
and production). It is meant for synchronization: read each locator afterwards (`booking.get`)
to see what changed.

```ts
const result = await legacy.withSession((session) =>
  session.reservation.searchByUpdateDate({
    pcc: 'ABCD',
    from: lastCutoff,              // an instant: Date, or ISO 8601 with Z or an offset
    to: new Date(),
    timeZone: 'America/Mexico_City', // the PCC's IANA zone: required
  }),
);
// result.status → 'complete' | 'truncated'
// result.reservations → [{ locator: 'ABCDEF' }, …] (no duplicates)
// result.respondedAt → '2026-11-16T20:24:13Z'; result.warnings → []
```

- **Sabre reads the window in local time**, without a zone. You pass instants and the PCC's
  `timeZone`; the SDK converts them with `Intl`. **`timeZone` has no default**: a wrong zone
  silently shifts the window by hours. A string without a zone (`'2026-11-16T14:00:00'`) throws a
  `TypeError`. It is not yet proven whether the zone is the PCC's or the Sabre host's (US Central):
  they differ by 1 h from March to November. If the zone Sabre answers in
  (`sabreLocalOffsetMinutes`) does not match `timeZone`, `warnings` carries `TIMEZONE_MISMATCH`.
- **Overlap the windows.** Start each pass at least 1 h before the previous cutoff while the zone
  question is open, and deduplicate by locator. It is not known whether `from` and `to` are
  inclusive, nor how long a change takes to show up in production (in CERT, under 2 minutes). The
  next cutoff is `respondedAt` minus the overlap, not `respondedAt` alone.
- **Too many results throws.** A synchronous search returns at most `maxItems` PNRs (up to 800;
  500 according to Sabre's change log), with no pages. When there are more, Sabre does not cut the
  list: it answers `200206` with no PNRs, and the SDK throws `SabreTripSearchError` with
  `reason: 'TOO_MANY_RESULTS'` (seen in CERT). Split the window and ask again.
  `status: 'truncated'` covers the `200006` warning and the counters that Sabre's guide
  describes, which have not been seen in a real response.
- `anyBranch` is `true` by default: every PNR the PCC can see. With `false` you only get the
  PNRs that PCC created, and lose the ones created elsewhere and ticketed there.
- A cancelled PNR still shows up with `searchType: 'ACTIVE'` (the default). `TripSearchTN`
  brings no `updatedAt`.
- Sabre stops a search after 20 s. If you pass a `signal` or a `timeoutInMs`, give it more than
  that.
- It is a read: it never sends `ResultAction` (which could place the PNRs in a queue), and it is
  retried on transport failures, not on business errors. An error from Sabre throws
  `SabreTripSearchError`, a `SabreBusinessError` with `service: 'tripSearch'`, Sabre's
  `code` and `severity`, and a `reason`: `NO_PRIMARY_CRITERIA`, `CRITERIA_TOO_WEAK`,
  `TOO_MANY_RESULTS`, `SEARCH_TIMEOUT`, `PCC_NOT_ACCESSIBLE` (no Branch Access to that PCC)
  or `UNKNOWN`. Only `TOO_MANY_RESULTS` has been seen in a real response (CERT, `200206` with
  `severity: 'WARNING'`); the shape of the others comes from Sabre's guide.

### Confirming a schedule change

`session.reservation.confirmAirSegments(request, options?)` (ADR-034) moves the PNR's `TK`
segments to `HK` with `UpdateReservationRQ` 1.19.0 `CONFIRM-ALL`, with the End Transaction in the
same call. It is a write.

```ts
const result = await legacy.withSession((session) =>
  session.reservation.confirmAirSegments({
    locator: 'ABCDEF',
    receivedFrom: 'SCHEDULE CHANGE',   // the transaction's received-from: required
    expectedSegmentIds: ['8', '9'],    // the TK segments you expect, by STL segment id
  }),
);
// result.status → 'confirmed' | 'noop'
// result.segments → [{ id: '8', sequence: 1, marketingCarrier: 'B6', flightNumber: '3309',
//   from: 'JFK', to: 'FLL', departure: '2021-03-30T11:45:00', previousStatus: 'TK', status: 'HK' }, …]
// result.changed → ['8', '9']; result.warnings → []
// result.respondedAt → '2026-11-20T15:02:11Z' (Sabre's eb:Timestamp, ISO 8601 UTC)
```

1. It reads the PNR again (`GetReservationRQ`, `Stateful`).
2. With no `TK` segment it returns `status: 'noop'` and writes nothing. If the `TK` segments are
   not exactly `expectedSegmentIds` (in any order), it throws `SabreReservationUpdateError` with
   `reason: 'SEGMENTS_CHANGED'`, `expectedSegments` and `actualSegments` (ids), and writes nothing.
3. It sends `CONFIRM-ALL` and compares the PNR in the response with the one it read: `changed`
   lists the segments whose status changed, and `warnings` carries `NOT_APPLIED` when an expected
   segment did not end up in `HK`, and `UNEXPECTED_CHANGE` (with `segmentIds`) when `changed` lists
   a segment you did not expect (a `KK` that became `HK`, for example).

- **`CONFIRM-ALL` confirms every `TK` in the PNR**, not just the ones you expect: that is why
  step 2 exists. Sabre has no way to confirm a single segment by id.
- **Open questions (Q-139, Q-140):** whether `CONFIRM-ALL` also touches `KK` segments, and how the
  STL segment id (`segments[].id`) relates to `booking.get`'s `itemId`. Take the ids from
  `segments` or from an STL read.
- **The update is never retried**: exactly one `UpdateReservationRQ` is sent, not even
  `PREVIOUS ENTRY ACTIVE` is retried, and `retry.maxRetries` other than `0` throws a `TypeError`.
  The read before it is retried by default (`USG_*_BUSY`, transient failures), and
  `retry: { maxRetries: 0 }` turns that off too.
- **Checks before the network:** a malformed request (a `locator` that is not six uppercase
  alphanumeric characters, an empty `receivedFrom`, an empty list of ids or an empty id, and, in
  `removeAirSegments` only, an empty `allowedStatuses`: `confirmAirSegments` has no such option)
  throws a `TypeError` before any call to Sabre. Repeated ids count once.
- **`signal`:** an abort before the update is sent rethrows the `AbortError` as it is; once the
  update is out, it throws `SabreUncertainOutcomeError` with `reason: 'ABORTED'`. The SDK's own
  [timeout](#timeouts) during the update throws the same error with `reason: 'TRANSPORT'`.
- `receivedFrom` goes in the update as `<ReceivedFrom><Name>…</Name></ReceivedFrom>`, as in
  Sabre's example. Production has accepted it with a 3-character value, and when the call changes
  something it stays in the PNR history. Its maximum length is still unknown (Q-141).
- An error from Sabre (`Errors/Error`, or `stl:ApplicationResults/Error`) sends
  `IgnoreTransaction` and throws `SabreReservationUpdateError` (`service: 'updateReservation'`,
  `reason: 'SABRE_ERROR'`, Sabre's `code`, text and `severity`): nothing was written. The same
  error in the read throws the same way, without `IgnoreTransaction`.
- What may have reached Sabre without a clear answer throws `SabreUncertainOutcomeError` with
  `operation: 'reservation.confirmAirSegments'` and the locator in `confirmationId`:
  `TRANSPORT` (network failure, or a connection cut while reading the response), `GATEWAY_5XX`
  (any SOAP fault, or a `5xx`), `UNPARSEABLE` (an unreadable body), `ABORTED` (an abort after
  sending), `END_TRANSACTION_PROBLEM` (`Success`
  together with `Errors`), `PREVIOUS_ENTRY_ACTIVE` (Sabre's own retries ran out while an entry
  of the update may still be running) or `PARTIALLY_APPLIED` (`Errors`, but some
  `UpdateResult` says `SUCCESS`). No `IgnoreTransaction` is sent. **Close the session and
  read the PNR again in a new one before retrying**: the uncertain change may still be pending in
  the session's work area, and a later End Transaction in the same session could commit it.
- `USG_*_BUSY` and a session error are thrown as they are: Sabre did not process the update.
- `onRawRequest` and `onRawResponse` are called once per call to Sabre: the read, the update and,
  when needed, the `IgnoreTransaction`.

#### Removing the old segments

`session.reservation.removeAirSegments(request, options?)` (ADR-034) deletes the air segments
you pick (usually the old `UN`/`HX` flights of a schedule change) with one `ProductUpdate op="D"`
per segment, all in a single `UpdateReservationRQ` with the End Transaction. It is a write.

```ts
const result = await legacy.withSession((session) =>
  session.reservation.removeAirSegments({
    locator: 'ABCDEF',
    receivedFrom: 'SCHEDULE CHANGE',   // required
    segmentIds: ['8', '10'],           // STL segment ids, one or more
    // allowedStatuses: ['UN', 'HX'],  // the default; HK is never in it
  }),
);
// result.status → 'removed'
// result.segments → the air segments left in the PNR, with previousStatus
// result.changed → ['8', '10']; result.warnings → []
```

1. It reads the PNR again (`GetReservationRQ`, `Stateful`).
2. It checks every segment in `segmentIds` and throws `SabreReservationUpdateError`, writing
   nothing (not even the other segments), with the first `reason` that applies:
   `'SEGMENT_NOT_FOUND'` (not in the PNR), `'SEGMENT_ID_MISMATCH'` (its `Product@id`, which is
   what `op="D"` deletes, is missing or differs from its id) or `'SEGMENT_STATUS_NOT_ALLOWED'`
   (its status is not in `allowedStatuses`). `actualSegments` lists the ids that failed.
3. It sends the deletes and compares the PNR in the response with the one it read: `changed`
   lists the segments that are gone (or changed status). `warnings` carries `NOT_APPLIED` when a
   requested segment is still in the PNR or its `UpdateResult` is not `SUCCESS`, and
   `UNEXPECTED_CHANGE` (with `segmentIds`) when `changed` lists a segment you did not ask for (a
   married segment the airline cancelled with it, for example). `NOT_APPLIED` can name a segment
   that is also in `changed`: that happens when its `UpdateResult` is not `SUCCESS` but the PNR
   no longer has it, so Sabre's two answers disagree; read the PNR again before trusting either.

- **`allowedStatuses` defaults to `['UN', 'HX']`** (`DEFAULT_REMOVABLE_STATUSES`): an `HK`
  segment is never deleted by default. Passing the list replaces the default (it is not added to
  it), and the statuses are uppercased and deduplicated; an empty list throws a `TypeError`.
- **Deleting `UN` segments also removed `TKNE` SSRs and `TicketingRequest`:** this is what was
  observed in production. Along with the segments, the PNR lost the `TKNE` SSRs linked to them and
  its `TicketingRequest` entries. Neither `changed` nor `warnings` says so: they only compare air
  segments.
- **Proven in production with `UN`; untested with `HX` (Q-140):** Sabre's example of `op="D"`
  deletes an `HK` segment, and that it deletes `HX` the same way is an assumption. The `Product@id`
  check of step 2 keeps a mismatch between the two ids from deleting another segment.
- **Partial deletes:** if Sabre answers `Errors` but shows that some delete went through (an
  `UpdateResult` with `SUCCESS`, or a requested segment missing from a `Reservation` that still
  lists air segments), it
  throws `SabreUncertainOutcomeError` with `reason: 'PARTIALLY_APPLIED'` and sends no
  `IgnoreTransaction`. Without that evidence, it is a `SABRE_ERROR` as above.
- Errors, uncertain outcomes (`operation: 'reservation.removeAirSegments'`), retries and raw
  callbacks work exactly as in `confirmAirSegments`: the update is sent exactly once, `PREVIOUS
  ENTRY ACTIVE` included, and after an uncertain outcome you close the session and read the PNR
  again in a new one.

#### Re-reading before retrying

After a `SabreUncertainOutcomeError` of `confirmAirSegments` or `removeAirSegments` you do not
know whether the change was saved. `legacy.withSession` already closes the session when the
callback throws, so do not reuse it: **read the PNR again in a new session** before anything else.

```ts
try {
  await legacy.withSession((session) => session.reservation.confirmAirSegments(request));
} catch (error) {
  if (!(error instanceof SabreUncertainOutcomeError)) throw error;
  // error.operation → 'reservation.confirmAirSegments'; error.confirmationId → 'ABCDEF'; error.reason
  const again = await legacy.withSession((session) => session.reservation.confirmAirSegments(request));
  // again.status → 'noop' if the change was saved, 'confirmed' if it was not
}
```

- **Calling the same method again in a new session is safe**, because it reads first and checks
  locally. `confirmAirSegments` answers `status: 'noop'` when the PNR no longer has `TK` segments
  (the change was saved) and writes again only if they are still there with the ids you expect.
  `removeAirSegments` throws `SEGMENT_NOT_FOUND`, writing nothing, when the segments are already
  gone, and deletes the ones that remain after a `PARTIALLY_APPLIED`.
- To look without writing, read the PNR with `sabre.booking.get` (`flights[].flightStatusCode`
  has each segment's status). How its `itemId` relates to the STL segment id is Q-140: do not
  compare them until it is confirmed.

### Daily sales

`session.reporting.dailySalesSummary(request?, options?)` reads the day's sales (the DQB
«Summary», `TKT_TravelAgencyReportsRQ` / `DailySalesSummaryRQ` 1.2.2): one transaction per movement
of the PCC on that day (sales, refunds, voids, EMDs and MCOs), with no cap, and the day's totals.

```ts
const report = await legacy.withSession((session) =>
  session.reporting.dailySalesSummary({ date: '2026-11-12' }),
);
// report.status → 'complete' | 'incomplete' | 'deferred'
// report.transactions[0] → { documentType: 'TKT', transactionCode: 'SALE', documentNumber,
//                            documentStatusCode, pnrLocator, passengerName, payments,
//                            transactionDateTime: '2026-11-12T11:02:00.000', … }
// report.totals → per transaction type, settlement and currency
```

- **One day per call**, no range. Without `date`, it is the current day, up to a few minutes
  before the call (production). The filters are `pcc`, `documentType`, `settlementType`,
  `airline` and `documentNumber`.
- **Dates and times come as Sabre sends them, without a time zone**: `transactionDateTime` is
  `'YYYY-MM-DDTHH:MM:SS.sss'`, in the PCC's local time in production. The SDK does not convert
  them, because it does not know the zone.
- **Only `status: 'complete'` is the whole day.** `incomplete` means Sabre could not read some
  documents (`failedDocuments`), so transactions are missing. `deferred` means Sabre cached the
  report (`deferred.reportId`) or is still running it: ask again later. The SDK does not send
  `CachedReportRQ`.
- A void does not add a transaction: the original sale stays as a `SALE` with
  `documentStatusCode: 'V'`, and does not count in `totals` (CERT).
- Amounts are strings, as Sabre sends them. **It carries passenger names** (`passengerName`); the
  SDK never logs them.
- Another PCC needs Branch Access. Without it Sabre answers `45100`, and the SDK throws
  `SabreBusinessError` (`service: 'dailySalesSummary'`). A filter with the wrong shape throws a
  `TypeError` without calling the network.
- **In CERT the report may have no data**: a PCC that does not issue gets a `complete` report
  with no transactions. Do not read an empty CERT report as proof of anything.
- It is a read: it is retried on transport failures, not on business errors.

### Queues

The queue operations live in `session.queue`. `pcc` is optional in every call and defaults to the
session's PCC. A queue (`QueueRef`) comes in three forms:

| Queue | `QueueRef` | Sent as |
| - | - | - |
| Numeric, 0 to 511 | `400` | `Number="400"` |
| Alphabetic, one or two uppercase letters | `'S'` | `Number="S"` |
| Named (QN and QNB tables) | `{ name: 'HOTELS' }` | `Name="HOTELS"` |

The queues returned by `count` can be passed straight to the other operations. `'S'` is the PCC's
**message queue**: it holds messages, not PNRs, and Sabre does not list it, so `list({ queue: 'S' })`
throws a `TypeError` without calling Sabre. Walk it by hand: `access({ queue: 'S' })` returns the
first message (`kind: 'message'`) and `ignore()` the next one, leaving it in the queue. `process`
and `place` inside `S` throw a `TypeError` without calling Sabre. `remove()` sends `QR`, but there
is no evidence yet of what Sabre does with the message. To tell it apart, `isMessageQueue(queue)`
returns `true` only for `'S'`, and `MESSAGE_QUEUE` is `'S'`:

```ts
import { isMessageQueue } from 'sabre-client';

const { queues } = await session.queue.count();
const pnrQueues = queues.filter(({ queue }) => !isMessageQueue(queue));
```

> **Migrating from 0.4.x**: `count` used to return the `S` queue as `{ name: 'S' }`, which Sabre
> rejects (`INVALID QUEUE NAME FORMAT`). It now returns `'S'`. Code that does
> `typeof q === 'number' ? … : q.name` no longer compiles, because `q` can be a `string`. A
> `{ name }` of one or two uppercase letters now throws a `TypeError` that tells you to pass the
> letter instead, and `'12'` or `'s'` throw too: each queue has a single form.

| Method | Sabre service | Returns |
| - | - | - |
| `count({ pcc?, queue?, range?, selection? })` | `QueueCountLLSRQ` | `{ queues: [{ queue, count }], totals, countedAt, additionalInfo?, warnings }` |
| `activity({ pcc?, queue?, range? })` | `QueueAnalysisLLSRQ` | `{ queues: [{ queue, numMessages, ended, ignored, … }], totals, analyzedAt, warnings }` |
| `list({ queue, pcc?, primaryPassenger?, selection? })` | `QueueAccessLLSRQ` (`List`) | `{ locators, entries, paragraph, warnings }`, without entering the queue |
| `access({ queue, pcc?, selection? })` | `QueueAccessLLSRQ` | `QueueStep` |
| `ignore()` | `QueueAccessLLSRQ` (`I`) | `QueueStep` |
| `remove({ from? })` | `QueueAccessLLSRQ` (`QR`) | `QueueStep` |
| `place({ to, locators? })` | `QueuePlaceLLSRQ` | `QueueStep` inside a queue, `{ placements, text, warnings }` outside |
| `exit()` | `QueueAccessLLSRQ` (`QXI`) | `void` |

```ts
type QueueStep =
  | { done: false; kind: 'pnr'; item: QueueItem; warnings: SabreWarning[] }
  | { done: false; kind: 'message'; message: { text: string[] }; warnings: SabreWarning[] } // queue 'S'
  | { done: true; reason: 'end-of-display' | 'empty'; message: string; warnings: SabreWarning[] };
```

> **Migrating from 0.4.x**: a step that is not done now has a `kind`. Check `step.kind === 'pnr'`
> before reading `step.item`. Only the `S` queue returns `kind: 'message'`.

- **`list` returns the whole queue in one response**: there is no paging, even with more than 1000
  PNRs (1221 in about 279 KB, in production). `selection` narrows it, but in the list Sabre only
  accepts `QD` (date placed on the queue, e.g. `{ function: 'QD', criteria: '05NOV' }`) or `AK`
  (the agent who placed it, PCC plus sine, e.g. `'PCC1AAT'`; not tested in the list yet).
  Any other code throws a `TypeError` without calling Sabre. The `placedAt` of a list entry is
  when the PNR was placed on the queue, the date `QD` filters on.
- **`count` filters**: `queue` counts one queue, and `range: { start, end }` a range of numeric
  queues; the two do not combine. With `range`, Sabre returns every queue in the range, **empty
  ones included** with `count: 0` (without filters it leaves them out), and `totals`
  (`{ messages, specials, pnrs }`) are those of the range, not of the whole PCC.
  `selection` takes up to 8
  filters, like `access`, and counts only the PNRs that match: the host accepts any code (`QD`,
  `AK`, `AL`, `PI`, `AC`… and combinations), and with the same `QD` the count matches `list`. It
  needs `queue`: without a queue Sabre answers `QUEUE SELECTED NOT VALID OR CLOSED`, and with a
  range, `KEYS NOT ALLOWED`, so the SDK throws a `TypeError` first. With `selection`,
  `totals.unfiltered` is how many PNRs the queue has before filtering (the host's
  `1 MATCHING PNRS OUT OF 80`); with `queue` alone Sabre sends no `totals`. `additionalInfo` reads
  `AdditionalQueueInfo` (a queue transferred elsewhere), typed from the design: no real response
  has carried it yet.

  ```ts
  const { queues, totals } = await session.queue.count({ queue: 20, selection: [{ function: 'QD', criteria: '08NOV' }] });
  // queues: [{ queue: 20, count: 1 }], totals: { unfiltered: 80 }
  ```
- **`activity`** returns, per queue, the eight counters of the host's `QA` screen: `numMessages`
  (on the queue now), `ended`, `ignored`, `moved`, `removed`, `transferred`,
  `leftMessageToContact` and `unableToReach`, plus `totals` for the PCC. Sabre also lists empty
  queues that have counters. No source says since when the counters run, so the SDK returns them
  as they come. Like `count`, it is a read: it is retried, it works inside or outside a queue, and
  it does not need duty code 9. It takes the same `queue` or `range` as `count` (not both): with
  `queue`, only that queue and no `totals`; with `range`, every queue in the range, even those
  with all counters at 0, and the range's `totals`.
- **Every queue result carries `respondedAt`**: Sabre's `eb:Timestamp`, in ISO 8601 UTC
  (`'2026-11-06T17:34:16Z'`). Unlike `countedAt` and `placedAt`, which come as the host sends them
  (no year, PCC local time), it has a year and a zone. It is missing only if Sabre does not send it.

- **The end of the queue is a result, not an error.** `END OF DISPLAY FOR REQUESTED DATA` gives
  `{ done: true, reason: 'end-of-display' }`, and an empty queue (`QUEUE SELECTED WAS EMPTY`)
  gives `reason: 'empty'`. In both cases the session is left outside the queue. Any other Sabre
  error is thrown as a `SabreBusinessError`.
- **The operations that move forward return the next item**, so there is no extra call per PNR.
  Inside a queue, `place` moves the current PNR to the target queues and returns the next one.
- **The SDK tracks whether the session is inside a queue** (`session.queue.state`: `'outside'`,
  `'inside'` or `'unknown'`). `ignore`, `remove` and `exit` outside a queue throw a `TypeError`
  without calling the network. So do `access` while inside a queue, and `place` with `locators`
  inside a queue or in `'unknown'`. When an operation fails inside a queue with an error that is
  not a session error, the state becomes `'unknown'`, because the SDK cannot tell whether Sabre
  left the session inside. Call `exit()` to get out: in `'unknown'`, it tolerates
  `CANNOT DO THIS IF OFF QUEUE`.
- **`place`**: inside a queue it places the current PNR. With `locators` (up to 6), it places
  those PNRs from outside a queue. Without either, it places the PNR in the AAA.
- **`instructionCode` (the PIC) is required in every `place` target.** It must be 0–191 or 200–254.
  Production rejects a `place` without it, although the design says it is optional.
- **`QueueItem`** has `locator`, the `placedAt` and `placedBy` of `Line`, `primaryPassenger` and
  `group` when Sabre sends them, and `paragraph`: the PNR in host format, line by line and
  untouched. `placedAt` is the text that arrived, with or without the year. Inside a queue it is
  when the PNR was created, not when it was placed on the queue: that one is the `placedAt` of
  `list`, and the two are different dates. `resolveHostDate`
  turns it into a full date.
- `count` inside a queue does not count the PNR on screen.

### Walking a queue with `process`

`process` enters the queue, calls your callback for each PNR, runs the action it returns and stops
at the end of the queue. It does nothing the primitives cannot do: it covers the common case and
makes sure the session leaves the queue.

```ts
const result = await legacy.withSession((session) =>
  session.queue.process({ queue: 12, limit: 200 }, (item) => {
    if (isDone(item)) return { action: 'remove' };
    if (needsReview(item)) return { action: 'place', to: [{ queue: 50, instructionCode: 11 }] };
    return { action: 'ignore' };
  }),
);
// result: { visited: number; ended: 'end-of-display' | 'empty' | 'limit' }
```

- When it reaches `limit`, it leaves the queue with `QXI`. `limit` is optional and has no default
  cap, but passing one is recommended.
- If the callback throws, `process` leaves the queue with `QXI` and rethrows. It does not turn the
  error into `ignore`. To carry on, catch the error in the callback and return `ignore`.

### Reading the paragraph

`parseQueueParagraph(item.paragraph, { referenceDate })` is a separate pure function that does not
run on its own. It returns `{ messages, passengers, segments, ticketing, receivedFrom, unparsed }`:
the queue notices (`011  SEE REMARKS` → `{ instructionCode: 11, text: 'SEE REMARKS' }`), names,
segments with their status, the ticketing field with an `issued` flag, and the received-from line.

- **It is best effort.** The host format has no contract. A line the parser does not recognize
  goes to `unparsed`, and the parser does not throw.
- **`referenceDate` is required.** Host dates have no year (`06SEP`), so the year is resolved
  against that date. Segments and ticketing take the nearest date within ±6 months, and the
  received-from line goes backwards. Dates come out as ISO strings without a time zone.
- It does not read deadlines that airlines write as free text in remarks, SSR or OSI. Their format
  belongs to each airline. The text is still in `paragraph`.

### Reading a `QUEUE_PLACE` remark

Get Booking returns where the PNR was placed as a remark with `type: 'QUEUE_PLACE'`. Its `text`
packs the PCC, the date, the queue and the PIC with no separators. `parseQueuePlaceRemark(text)`
splits it:

```ts
parseQueuePlaceRemark('Q1W25SEP146/015'); // { pcc: 'Q1W', date: '25SEP', queue: 146, pic: 15 }
```

It returns `null` if the text does not have that shape, or if the day, month, queue (0–511) or PIC
(0–191, 200–254) are out of range. `date` has no year: resolve it with
`resolveHostDate(date, referenceDate)`. Reading the remarks from the booking is up to you.

### Testing your queue logic: `sabre-client/testing`

`sabre-client/testing` is a separate entry point with a fake of Sabre's sessions and queues. It is
not part of the main bundle. `createQueueFake` returns a `fetch` that you pass in `config.fetch`,
so your test goes through the SDK's real transport, session and parsing, without the network:

```ts
import { SabreLegacy } from 'sabre-client';
import { createQueueFake } from 'sabre-client/testing';

const fake = createQueueFake({
  queues: {
    '12': [
      [' 1.1DOE/JANE', ' 1 XX 123Y 15DEC 2 MEXCUN HK1', 'ABCD.ABCD*AAA 1200/01NOV26 AAAAAA H'],
      { locator: 'BBBBBB', paragraph: [' 1.1ROE/JOHN'] },
    ],
  },
});
const legacy = new SabreLegacy({ ...config, fetch: fake.fetch });

await legacy.withSession((session) => session.queue.process({ queue: 12 }, () => ({ action: 'remove' })));

fake.locators(12); // []
fake.openSessions; // 0: the session was closed
```

- Each PNR is a paragraph, with the locator taken from its signature line, or
  `{ locator, paragraph?, placedAt?, placedBy?, primaryPassenger? }`. A paragraph without a
  signature line gets a synthetic one. `pnrs` adds PNRs that are not in any queue, for
  `place({ locators })`. The fake has no AAA: outside a queue, `place` needs `locators`.
- `queues['S']` is the message queue: each item is a message's text (`string[]`), not a PNR.
  `access` shows it without `Line`, as Sabre does, and `fake.messages()` lists the ones left.
  That `remove` takes a message out is an assumption of the fake, not tested against Sabre.
- `queue.activity`: `numMessages` comes from the fake's queues (without the PNR on screen, as in
  `count`, as CERT does). The other seven counters are 0 unless you seed them with
  `activity: { '9': { ignored: 27 } }`. The fake's actions do **not** change them: no one has
  tested which counter Sabre raises for each action.
- `reservation.history`: `histories: { AAAAAA: [transactions] }` sets what each PNR returns, in
  the shape of `ReservationHistoryTransaction` (missing lists come back empty, `seats` included;
  an `action: ''` is sent without `Action`). A PNR the fake
  knows without a seeded history returns one synthetic transaction (its creation), and an unknown
  locator gives a host error marked as not simulated. Inside a queue, the history of another PNR
  is rejected with `NAK6 -NOT ALLOWED- FINISH OR IGNORE OTHER ACTIVITY` and the one on screen is
  returned, as in CERT.
- It answers like production: empty queues, the end of the queue, `place` moving the PNR, the
  required PIC, and an expired session with `fake.expireSessions()`. `fake.calls` lists what the
  SDK asked for.
- `queue.count` and `queue.activity` with `queue` or `range` answer like production: one queue
  without `totals`, or every queue in the range, empty ones included.
- `selection` is simulated for `QD`, `AK`, `AL`, `PI` and `AC` (`QUEUE_FAKE_SELECTION_FUNCTIONS`),
  in `access`, `list` and `count`, combined with AND:
  - `QD` filters on `placedAt` (`'05NOV'` or `'5NOV'`);
  - `AK` filters on `placedBy`, PCC plus sine (`'ABCDAAT'`);
  - `AL` filters on the airline of the paragraph's air segments, and `AC` on their status (one
    letter matches every status that starts with it);
  - `PI` filters on the PIC `place` used, or else on the paragraph's PIC notice (`011  SEE REMARKS`).

  `access` walks only the PNRs that match and ends with `END OF DISPLAY`, also on entering when
  none match (an assumption of the fake), and `ignore`, `remove` and `place` skip the rest. `list`
  returns only the matching `Line`s and, like Sabre, rejects any code other than `QD` or `AK`.
  `count` with `queue` counts the matches and returns `totals.unfiltered`; with `range` or without
  a queue it gives Sabre's errors. Any other code gets a host error marked as not simulated,
  never the whole queue.
- `reporting.dailySalesSummary`: `dailySales` seeds the transactions per PCC and date
  (`{ ABCD: { '2026-11-12': [transactions] } }`, in the shape of `DailySalesTransaction`), or a
  day with `status: 'incomplete'` or `'deferred'`, or an `errorCode` like `'45100'`. Without
  `pcc` it uses the session's PCC; without `date`, the day of `now()` in `dailySalesTimeZone`
  (an IANA zone, `'UTC'` by default). A PCC or day that is not seeded gives an empty `complete`
  report. The `documentType` filter is simulated, the other filters are not, and `totals` come
  back empty.
- `reservation.searchByUpdateDate`: `tripSearch.reservations` seeds the PNRs, each with its
  `locator`, the PCC that created it (`createdBy`), the other PCCs that can see it
  (`visibleTo`), the instants it changed (`updatedAt`, one or several) and `pastDate`. It needs
  `tripSearchTimeZone`, the IANA zone in which Sabre reads `After`/`Before` and writes the
  root `TimeStamp` (no default, like the request's `timeZone`). A consumer that passes another
  zone gets the window shifted and `TIMEZONE_MISMATCH`, as with Sabre. `anyBranch: false` returns
  only the PNRs created by that PCC, and `searchType` follows `pastDate`. Both edges of the window
  count (an assumption of the fake). More PNRs than `maxItems` give `200206` with no list, as
  with Sabre. `tripSearch.limit` (800 by default) is the view's cap: only when `maxItems` is above
  it and the PNRs too does the fake truncate, with `TotalResults` and `200006` (not seen in Sabre). `tripSearch.errors` forces errors in order, one per search, by
  `reason`. **Not simulated**: the delay between a change and its appearance.
- **Not simulated**: PCCs in the queues (they are the same for any `pcc`) and the host's combination rules
  for `selection`.
- `queueFixtures` holds the anonymized responses recorded in production (`walk`, `emptyQueue`,
  `place`, …), as `{ operation, status, body }`. Each one has its own locator aliases (`walk`:
  `AAAAAA`–`AAAAAD`, `place`: `AAAAAE`–`AAAAAF`, `placeWithoutInstructionCodeInside`:
  `AAAAAG`–`AAAAAH`), and their signature lines keep their shape (`… <alias> H`).
- `queueFakePnrs(fixture)` turns a recording into the fake's PNRs: those of `list` first, in
  order, with their `Line`, and the paragraph `access`, `ignore`, `remove` or `place` showed for
  each one. You choose the queue, and you can mix fixtures. The PNRs of `queueFixtures` have no
  `primaryPassenger`: `list` was recorded without `primaryPassenger: true` (`/LN`), so Sabre did
  not send the name. If you need one, add it with a `map`:

  ```ts
  const fake = createQueueFake({
    queues: { '9': queueFakePnrs(queueFixtures.walk), '50': [] },
    pnrs: queueFakePnrs(queueFixtures.place),
  });

  const withPassenger = queueFakePnrs(queueFixtures.walk).map((pnr, index) => ({
    ...pnr,
    primaryPassenger: `TEST/PASSENGER${index + 1}`,
  }));
  ```

#### Itinerary changes (`confirmAirSegments` and `removeAirSegments`)

`reservationUpdate` seeds the PNRs with their air segments (`id`, `status` and, optionally,
`sequence`, airline, flight, origin, destination and local times). `productId` is the
`Product@id` that `op="D"` deletes: by default, the same as `id`; a different one, or `null` to
leave it out, forces `SEGMENT_ID_MISMATCH`. The fake answers
`GetReservationRQ`, `UpdateReservationRQ` (`CONFIRM-ALL` and `ProductUpdate op="D"`) and
`IgnoreTransactionLLSRQ`, and keeps each PNR's state: `confirmAirSegments` and
`removeAirSegments` read back what the previous write left, so `noop`, `SEGMENTS_CHANGED`,
`SEGMENT_NOT_FOUND` and `SEGMENT_STATUS_NOT_ALLOWED` come out as with Sabre.

```ts
const fake = createQueueFake({
  reservationUpdate: {
    reservations: [{ locator: 'ABCDEF', segments: [{ id: '8', status: 'TK' }, { id: '9', status: 'UN' }] }],
    outcomes: [{ uncertain: 'TRANSPORT', applied: true }],
  },
});

await session.reservation.confirmAirSegments(request); // SabreUncertainOutcomeError, reason TRANSPORT
fake.airSegments('ABCDEF'); // [{ id: '8', status: 'HK', … }, { id: '9', status: 'UN', … }]
await otherSession.reservation.confirmAirSegments(request); // noop: the change was already saved
```

- A locator that is not seeded gives `700226` on the read.
- `reservationUpdate.outcomes` forces the outcome of each `UpdateReservationRQ`, in order. A
  `noop` or a `SEGMENTS_CHANGED` sends no Update, so it consumes none:
  - `'applied'` (the default): the `TK` segments become `HK`, or the requested segments leave
    the PNR and the rest are renumbered;
  - `'notApplied'`: `Success` with no change, and the SDK warns `NOT_APPLIED`. With
    `{ notApplied: { status: 'FAILED' } }`, each removal's `UpdateResult@Status` is that one;
  - `{ sideEffects: { '9': null } }`: writes what was asked and also removes (`null`) or changes
    the status (`'UC'`) of a segment nobody asked for, to test `UNEXPECTED_CHANGE`;
  - `{ error: { code, message?, severity? } }`: a Sabre error with nothing written, followed by
    the SDK's `IgnoreTransaction`. `700432`, `700411`, `700408` and `500810` carry the text from
    the sources. With `removed: ['8']` (removals requested in that Update), it is a partial
    removal: those are saved and the response carries their evidence, to test
    `PARTIALLY_APPLIED`;
  - `{ uncertain, applied? }`, with `TRANSPORT`, `GATEWAY_5XX`, `UNPARSEABLE`, `ABORTED` (an
    `AbortError` even when the call has no `signal`), `END_TRANSACTION_PROBLEM` and
    `PREVIOUS_ENTRY_ACTIVE`. `applied` says whether the change was saved, to test your re-read;
    by default, only with `END_TRANSACTION_PROBLEM`.
- `fake.calls` records `getReservation`, `updateReservation` (with the locator and the
  `receivedFrom`) and `ignoreTransaction`. `fake.airSegments(locator)` returns the current state.
- **Not simulated**: the AAA. An Update with no previous read in the session gets a fault marked
  as not simulated, and `700408` only comes out when forced.

#### Shopping, bookings and ticketing (REST)

The same `fake.fetch` also answers the REST client (`Sabre`): the token, Bargain Finder Max,
Revalidate Itinerary, Get Seats, Create, Get and Cancel Booking, and Fulfill and Void Flight Tickets.
Pass it in the `Sabre` config to run the whole flow, from the search to the void, without the network:

```ts
import { Sabre } from 'sabre-client';
import { createQueueFake } from 'sabre-client/testing';

const fake = createQueueFake({
  bookings: { ABCDEF: {} }, // or let booking.create make FAKEAA, FAKEAB…
  ticketing: { fulfill: [{ downline: 'COMMISSION_REQUIRED' }, 'issued'] },
});
const sabre = new Sabre({ ...config, fetch: fake.fetch });

await sabre.tickets.fulfill(request); // SabreUncertainOutcomeError, reason DOWNLINE_SERVICE_ERROR
await sabre.tickets.fulfill(request); // issued: one TE ticket, shown by booking.get
await sabre.booking.cancel({ confirmationId: 'ABCDEF', cancelAll: true, flightTicketOperation: 'VOID' });
await sabre.tickets.verify({ confirmationId: 'ABCDEF' }); // notFound: the ticket is now TV

// Choose the next outcome on the same fake, without creating it again:
fake.ticketing.next({ fulfill: { uncertain: 'TRANSPORT', issued: true } });
```

- `air.bargainFinderMax` returns up to three made-up itineraries for the requested airports, dates and
  passengers, always the same ones: two nonstops (`XX101` at 08:00 for 100 USD and `XX102` at 14:00
  for 110 USD) and a connection through `ZZZ` (`XX201` and `XX202`, 210 USD), left out with
  `MaxStopsQuantity: 0`. Each following leg adds 10 to the flight numbers (`XX111`…) and its price.
  Prices are per passenger, the same for every passenger type, with 10% of taxes. It ignores the
  requested time and the rest of the preferences, such as airlines and cabin.
- `air.revalidateItinerary` returns the flights of the request, priced with the same rule, so a
  fake itinerary keeps its price. It accepts any flight and never says that one is sold out.
- `air.getSeats` returns the same small map for every flight: `10A` and `10C` cost 35.00, `10B` is
  taken, `11C` is display only, and `11A`, `11B` and row 12 are free. By `pnrLocator` it needs a
  booking made with `booking.create`; an unknown locator gives the `502` seen in CERT.
- `booking.get` returns the flights and seats sent to `booking.create`, and the ticket costs what
  the search said per passenger. With flights that are not from the fake's search the ticket costs
  100.00.
- Once booked, the fake handles **one passenger and one ticket**, whatever the search asked for:
  `booking.get` returns one traveler, `air.getSeats` by `pnrLocator` one adult, and
  `tickets.fulfill` one ticket at the per-passenger price. With several passengers, the tickets do
  not add up to the `totalPrice` of the search.
- A search, revalidation or seat request the fake cannot read gets a `400` `NOT_SIMULATED` that says
  why (`SabreGatewayError`).

- `tickets.fulfill` issues one `TE` ticket per booking, which then shows in `booking.get` and
  `tickets.verify`. A second fulfill on a booking with a live ticket gives `BOOKING_FULFILLED`.
- `booking.cancel` with `VOID` turns the live tickets into `TV`, returns their numbers in
  `voidedTickets` and, with `cancelAll`, cancels the booking in the same call. `isTicketed` stays
  `true`, as in CERT. `VOID` on a booking without tickets gives `NO_ITEMS_CANCELLED` with
  `UNABLE_TO_VOID_TICKET` and cancels nothing.
- `tickets.void` turns the requested tickets (or every live one, by `confirmationId`) into `TV` and
  leaves the booking alive. With a ticket it cannot void, `HALT_ON_ERROR` voids nothing and
  `ALLOW_PARTIAL_CANCEL` voids the rest. That `HALT_ON_ERROR` voids nothing is an assumption, not
  something seen in CERT: Sabre may have voided the previous tickets. Test that case with
  `PARTIALLY_APPLIED`.
- `ticketing.fulfill` and `ticketing.void` force the next outcomes, in order:
  - `'issued'` or `'partial'` (`PARTIAL_FULFILLMENT`);
  - `{ uncertain: reason, issued? }` for every reason of `SabreUncertainOutcomeError`. `issued` says
    whether the booking really got the ticket, so you can test your verification. With
    `NOT_COMMITTED` the ticket exists but Get Booking does not show it (a ghost ticket);
  - `{ downline }` for the four `DOWNLINE_SERVICE_ERROR`s seen in CERT, with their real text:
    `INVALID_TICKET_STOCK`, `COMMISSION_REQUIRED`, `HARDCOPY_PRINTER` and `SECURE_FLIGHT`;
  - `{ error, description? }` for any other Fulfill error, such as `PRICE_MISMATCH`;
  - for the void, `'voided'`, `{ uncertain, voided? }` or `{ uncertain: 'PARTIALLY_APPLIED' }`,
    which voids the first live ticket (the first of the request in `tickets.void` by `tickets`),
    keeps the booking and answers with an error. `tickets.void` and `booking.cancel` with `VOID`
    share this list: each call takes the first outcome left, whichever it is. `PARTIALLY_APPLIED`
    needs two or more tickets to void (seed them in `bookings`) and does not go with
    `ALLOW_PARTIAL_CANCEL`, where that error would be a warning: otherwise the fake answers a
    `400` `NOT_SIMULATED` that says why (`SabreGatewayError`), voids nothing and leaves the
    outcome in the list. `UNPARSEABLE` answers HTML. An empty `200` (`{}`), one with only
    warnings or an error such as `SYSTEM_SLOW_DOWN` cannot be forced, but they give the same
    class and `reason`.
- `fake.ticketing.next({ fulfill, void })` takes one of those outcomes, or a list, and puts it
  before the ones still pending. An invalid outcome throws a `TypeError` and changes nothing.
- `fake.calls` records `token`, `bargainFinderMax`, `revalidateItinerary`, `getSeats`,
  `createBooking`, `getBooking`, `cancelBooking`, `fulfill` and `voidTickets`, with the locator when
  the call has one.
- **Not simulated**: real schedules, fares and availability (the shopping data is an assumption with
  the shape the SDK reads, not a copy of Sabre), the fares and passengers of a booking (Get Booking
  returns a minimal one), issuing more than one ticket per booking, `targetPcc` (any PCC sees the
  same bookings) and `session.command()`.

`examples/queue-review.mjs` is a full example, and its test runs it against the fake.

#### Anonymizing recorded responses

`createAnonymizer` applies the rule the SDK's fixtures were recorded with, so you can store
Sabre's responses (for example from `onRawResponse`) without passenger data:

```ts
import { createAnonymizer } from 'sabre-client/testing';

const anonymizer = createAnonymizer({ secrets: [pcc, username] });
const safe = anonymizer.anonymize(raw.body); // a whole SOAP envelope
anonymizer.maskParagraph(item.paragraph); // host-format lines
if (anonymizer.leaks(safe).length > 0) throw new Error('real data left');
```

In a browser bundle, import it from `sabre-client/anonymize` instead. It has only
`createAnonymizer`, `isSafeHostLine` and their types, without the fake or `queueFixtures`, which
`sabre-client/testing` carries in a single module (about 230 KB) that bundlers cannot drop:

```ts
import { isSafeHostLine } from 'sabre-client/anonymize';
```

- Each locator gets an alias (`AAAAAA`, `AAAAAB`…), the same one everywhere it appears, also in
  later texts passed to the same anonymizer. `PassengerName` becomes `PASAJERO/UNO`, `Group`
  becomes `GRUPO`, `AgentSine` becomes `AAA` (except `SABRE`), `PseudoCityCode` becomes `XXXX`,
  `LNIATA` becomes `XXXXXX`, and each `secret` becomes `XXXX`.
- In host-format lines (`<Text>`, or `maskLine` and `maskParagraph`), only the lines of a
  whitelist stay as they are (`isSafeHostLine`: empty lines, PIC notices like `011  SEE REMARKS`,
  section titles, the end of the queue). In the others, letters become `X` and digits `9`. The
  signature line keeps its shape, and its locator only if it is already an alias.
- `leaks(text)` lists the real data still in `text` (`'secret'`, `'locator'`, `'name'`,
  `'pnrLine'`, `'token'`): use it before writing a file.
- Use one anonymizer per recording. It is a rule, not a guarantee: check what you store.

## Error handling

Every error thrown by the SDK extends `SabreError`:

| Class | When | Extra fields |
| - | - | - |
| `SabreGatewayError` | HTTP or gateway failure (`ERR.2SG.*`, `401`, `429`, `5xx`, OAuth errors), a network failure or a [timeout](#timeouts) (both without `status`) | `protocol`, `status`, `code` |
| `SabreOrchestrationError` | Orchestrated service error inside a `200` (`SP.*`) | `code` |
| `SabreBusinessError` | Error from a service's own catalog (e.g. `No Availability`, a booking that was not created) | `service`, `code`, `warnings`, `errors` |
| `SabreSessionError` | SOAP session failure in `SabreLegacy`, a subclass of `SabreGatewayError` | `kind`: `'limit'` (more than 50 sessions), `'invalid'`, `'expired'`, `'blocked'` |
| `SabreUncertainOutcomeError` | Issuance, void or PNR update may or may not have happened (`tickets.fulfill`, `tickets.void`, `booking.cancel` with `VOID`, `reservation.confirmAirSegments`, `reservation.removeAirSegments`): verify before retrying | `operation`, `confirmationId`, `reason`, `tickets`, `requestedTickets`, `warnings` |
| `SabreTripSearchError` | Error from `Trip_SearchRQ` in `reservation.searchByUpdateDate`, a subclass of `SabreBusinessError` | `reason`, `severity`, plus those of `SabreBusinessError` |
| `SabreReservationUpdateError` | A write of `reservation.confirmAirSegments` or `removeAirSegments` that did not happen (Sabre's error or the local check), a subclass of `SabreBusinessError` | `reason`, `severity`, `expectedSegments`, `actualSegments`, plus those of `SabreBusinessError` |
| `SabreWarning` | Non-fatal warning (e.g. `category: WARNING` in Create Booking) | `service`, `code` |

All of them have `retryable`, which says whether the retry policy may try again.

```ts
import { SabreBusinessError, SabreGatewayError } from 'sabre-client';

try {
  await sabre.booking.create(request);
} catch (error) {
  if (error instanceof SabreBusinessError) {
    console.error(error.service, error.code, error.message);
  } else if (error instanceof SabreGatewayError) {
    console.error(error.status, error.code);
  }
  throw error;
}
```

With two copies of the package, such as two versions in `node_modules` or a client kept across a hot
reload, `instanceof` is `false` for the errors of the other copy. `isSabreError(error)` still
recognizes them, `SabreWarning` included. Tell the classes apart by `name`:

```ts
import { isSabreError } from 'sabre-client';

if (isSabreError(error) && error.name === 'SabreBusinessError') {
  console.error(error.message, error.retryable);
}
```

Both copies have to be `0.11.0` or later. `isSabreError` only covers `SabreError` and its subclasses:
the `TypeError` that the SDK throws for invalid input gives `false`.

> [!WARNING]
> `SabreError.raw` holds the original response fragment, untouched, for debugging. It **can
> contain credentials or passenger data**. It is not enumerable, so it does not show up in
> `JSON.stringify` or object spreads, but you can still read `error.raw`. Never send it to a
> logger, error tracker or monitoring service without sanitizing it first.

## Raw response

Every REST operation (`air.bargainFinderMax`, `air.revalidateItinerary`, `air.getSeats`,
`booking.create`, `booking.get`, `booking.cancel`, `tickets.fulfill`, `tickets.verify` and
`tickets.void`), and
every `SabreLegacy` operation, accepts
an `onRawResponse` callback in its
options, next to `signal`. It receives Sabre's response as it arrived, for example to store it
next to the typed result. For `air.getSeats`, `operation` names the endpoint that was called
(`air.getSeatsByPayload` or `air.getSeatsByPnrLocator`):

```ts
import type { SabreRawResponse } from 'sabre-client';

let raw: SabreRawResponse | undefined;
const booking = await sabre.booking.get({ confirmationId }, { onRawResponse: (r) => (raw = r) });
// raw: { operation: 'booking.get', protocol: 'rest', status, headers, body, attempts }
```

- It is called **once**, with the last HTTP attempt, before the operation returns or throws.
  It is also called when the operation throws `SabreBusinessError` (a `200` with `errors[]`) or
  `SabreGatewayError` (a non-`2xx`). After retries, `attempts` counts every HTTP attempt.
- It is not called if no attempt got an HTTP response (network error, abort), nor for token
  requests. After a `401`, it gets the response of the retry with the new token.
- It is synchronous and its return value is ignored. If it throws, the SDK catches it, logs
  `sabre.request.rawResponseHookFailed` without the body, and the operation carries on: a
  failing callback never makes `booking.create` lose its `confirmationId`. To persist
  asynchronously, keep the value and write it after the call returns.

In `SabreLegacy`, `protocol` is `'soap'`, `body` is the whole SOAP envelope, and `operation` is
`'openSession'`, `'close'`, `'ping'`, `'command'`, `'queue.<method>'`, `'reservation.history'`,
`'reservation.searchByUpdateDate'`, `'reservation.confirmAirSegments'`, `'reservation.removeAirSegments'` or `'reporting.dailySalesSummary'`. `tickets.verify` reports `'booking.get'`, the Get Booking it runs. The session token
(`BinarySecurityToken`) is replaced by `[REDACTED]` wherever it appears. Nothing else is changed.

> [!WARNING]
> `body` is the raw response and **contains passenger data**. The SDK never sends it to the
> logger. Where you store it is up to you.

## Raw request

The same operations accept `onRawRequest`, next to `onRawResponse`. It receives what the SDK sent
over the network, for example to show the real request next to the response:

```ts
import type { SabreRawRequest } from 'sabre-client';

let sent: SabreRawRequest | undefined;
await sabre.booking.get({ confirmationId }, { onRawRequest: (r) => (sent = r) });
// sent: { operation: 'booking.get', protocol: 'rest', method, url, headers, body, attempts }
```

- `operation` is the same value `onRawResponse` gets. `url` is the full URL, with its query
  string. `headers` are the ones sent, **without `Authorization`** (the whole header is dropped).
  `body` is the text sent, or `undefined` if there was none. In REST it is untouched; in
  `SabreLegacy` it is the whole SOAP envelope with the `BinarySecurityToken` replaced by
  `[REDACTED]`, as in the response.
- It is called **once**, with the last attempt sent, before the operation returns or throws and
  before `onRawResponse`. Unlike `onRawResponse`, it is also called when no attempt got an HTTP
  response (network error, abort), as long as at least one was sent. It is not called if the
  operation throws before sending anything (for example a `TypeError` from validation).
- In SOAP, `eb:MessageId` and `eb:Timestamp` are new on every attempt, so the envelope you get is
  the one of the last attempt.
- It is not called for authentication: the OAuth token request, `openSession`
  (`SessionCreateRQ`, whose envelope carries the EPR password) and `close` (`SessionCloseRQ`).
- It is synchronous and its return value is ignored. If it throws, the SDK logs
  `sabre.request.rawRequestHookFailed` without the body, and the operation carries on.

> [!WARNING]
> `body` and `url` **contain passenger data** (locators, names, contact details). The SDK never
> sends them to the logger. Where you store them is up to you.

## Retries

Only idempotent operations are retried: Bargain Finder Max and Revalidate Itinerary (both
are read-only `POST`s), plus Get Booking and `tickets.verify`. Create Booking, Cancel Booking,
`tickets.fulfill` and `tickets.void` are never retried. Retries use exponential backoff with
full jitter and a 500 ms floor, on `429`, `500`, `503`, `504`, `SP.PROVIDER_ERROR` and the
temporary errors in the Bargain Finder Max catalog.

In `SabreLegacy`, `count`, `list`, `ping`, `reservation.history`, `reservation.searchByUpdateDate`
and `reporting.dailySalesSummary` are reads and are retried on transient failures. The
operations that move the queue cursor (`access`, `ignore`, `remove`, `place`, `exit`) are retried
only on the `USG_*_BUSY` codes, which are taken to mean that Sabre did not process the request, and on
`PREVIOUS ENTRY ACTIVE` (3 × 1 s). They are never retried after a network failure, because the PNR
may already have moved: the queue state becomes `'unknown'`. The update in
`reservation.confirmAirSegments` and `removeAirSegments` is never retried, not even on `PREVIOUS ENTRY ACTIVE`: it commits
in the same call.

A REST read that [times out](#timeouts) is retried like one that failed on the network. In a SOAP
session, nothing is retried after a timeout.

## Timeouts

Each HTTP attempt has 80 s to finish, response body included, over REST and SOAP. Change it with
`timeoutInMs`, in the client or in a single call; the call wins:

```ts
const sabre = new Sabre({ environment, credentials, timeoutInMs: 60_000 });
await sabre.booking.get({ confirmationId }, { timeoutInMs: 20_000 });
```

It takes a number greater than 0 and up to 2147483647 (the limit of `setTimeout`), or `Infinity`
to disable it. Anything else, `0` included, throws a `TypeError`.

| What timed out | Error | Retried |
| - | - | - |
| A REST read | `SabreGatewayError` with `retryable: true` | Yes, per the [retry policy](#retries) |
| A read in a SOAP session (`ping`, `queue.count`, `reservation.history`, `session.command` with `idempotent`…) | `SabreGatewayError` with `retryable: false`: do not repeat it in the same session | Never |
| `tickets.fulfill`, `tickets.void`, `booking.cancel` with `VOID`, or the update of `reservation.confirmAirSegments` and `removeAirSegments` | `SabreUncertainOutcomeError` with `reason: 'TRANSPORT'` | Never |
| Any other write (`booking.create`, `booking.cancel`, `openSession`, the queue cursor, `queue.place`, `session.command` without `idempotent`) | `SabreGatewayError` with `retryable: false`: Sabre may have done it, so check first | Never |

In the `SabreGatewayError` of a timeout, `cause.name` is `'TimeoutError'` and there is no `status`.

- **The timeout is per attempt, not per operation.** With the defaults, a REST read that hangs every
  time takes 4 attempts × 80 s plus up to 3.5 s of waits to fail: **323.5 s**. To limit the whole
  operation, pass a `signal` (`AbortSignal.timeout(ms)`) or lower `retry.maxRetries`.
- **Your `signal` still works**, and whichever comes first wins. An abort of yours is never
  retried and throws the signal's `reason` as is, or `SabreUncertainOutcomeError` with
  `reason: 'ABORTED'` in the operations that can be uncertain.
- **The token request uses the client's `timeoutInMs`, not the call's**, and has its own retries,
  because concurrent calls share it. A call with a short timeout can take longer when it has to get
  a token first, and your `signal` does not cut that wait either.
- **An `openSession` that times out can leave an orphan session.** Sabre may have opened it, but its
  token never arrived, so nobody can close it: it stays open until it expires from inactivity and
  counts towards the limit of 50. Do not reopen in a loop. The same goes for `withSession`.
- **After a `queue.place` that times out**, the PNR may already be in the queue. Check before placing
  it again.
- **`withSession` can deliver the error later than the call's timeout.** It closes the session first,
  and that close uses the client's `timeoutInMs`: if Sabre is hanging, a
  `session.command` with `timeoutInMs: 5_000` takes 85 s to fail with the defaults. To avoid it,
  lower the client's `timeoutInMs`, or use `openSession` and `session.close({ timeoutInMs })`.
- **In a SOAP session, a timeout does not stop the work in Sabre**, and the session may not work for
  the next call: the previous entry may still be running. That is why the SDK does not retry there,
  not even a read. Close the session and open another one to try again. The SDK does not mark the
  session as unusable, and it does not send `eb:Timeout`.
- **`queue.process` still leaves the queue after a timeout.** It sends `QXI` in the same session, which
  can fail or time out too: with the defaults, the original error can take 80 s more to arrive.
- **With `keepAlive`, a call can wait for the ping.** A call made while the ping is in flight waits for
  it: up to 80 s if the ping hangs (the client's `timeoutInMs`), and neither the call's `timeoutInMs`
  nor its `signal` shortens that wait. The ping is not repeated after a timeout: it logs
  `sabre.session.keepAliveFailed` and `keepAlive` turns off.

## Token reuse

By default the token lives in memory, one per `Sabre` instance. To share it between
processes (scripts, serverless functions), pass a `tokenStore`. The SDK does not ship any
implementation:

```ts
import type { SabreTokenStore } from 'sabre-client';

const tokenStore: SabreTokenStore = {
  async get(key) {
    return JSON.parse((await kv.get(key)) ?? 'null') ?? undefined;
  },
  async set(key, token) {
    await kv.put(key, JSON.stringify(token));
  },
};
```

`key` identifies the environment, the OAuth version and a hash of the credential identity,
so one store can serve several clients. It contains no secrets, but the stored token is one:
protecting it is up to you. If `get` or `set` throws, the SDK falls back to its in-memory
cache.

## Logging

Logging is off unless you pass a `logger`. It is compatible with `console` and `winston`;
for `pino`, swap the arguments:

```ts
const sabre = new Sabre({
  environment: 'sandbox',
  credentials,
  logger: {
    debug: (m, c) => pino.debug(c, m),
    info: (m, c) => pino.info(c, m),
    warn: (m, c) => pino.warn(c, m),
    error: (m, c) => pino.error(c, m),
  },
});
```

The SDK logs structured events (`sabre.request.start`, `sabre.request.end`,
`sabre.request.retry`, `sabre.request.rawResponseHookFailed`,
`sabre.request.rawRequestHookFailed`, `sabre.auth.token.refresh`,
`sabre.auth.token.store`, `sabre.booking.seat.priced`, `sabre.session.open`,
`sabre.session.close`, `sabre.session.closeFailed`, `sabre.session.keepAliveFailed`,
`sabre.session.command`, `sabre.queue.exitTolerated`, `sabre.queue.exitFailed`,
`sabre.reservation.ignoreFailed`), never raw
request or response bodies. Secrets, the `Authorization` header and passenger data are always
redacted before they reach your logger.

## Changelog

See [CHANGELOG.md](./CHANGELOG.md).

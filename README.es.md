# sabre-client: SDK de TypeScript para Sabre GDS (REST + SOAP)

Un cliente tipado para las APIs REST y SOAP de Sabre: búsqueda de vuelos, revalidación, reserva, mapas de asientos, emisión de boletos, sesiones SOAP con estado, colas e historial del PNR.
Un solo juego de credenciales, OAuth gestionado, errores tipados y solo Web Standard APIs (Node.js `>=22.12`, ESM).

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

// REST: leer una reserva
const sabre = new Sabre({ environment: 'sandbox', credentials });
const booking = await sabre.booking.get({ confirmationId: 'ABC123' });

// SOAP: contar los PNR de cada cola, dentro de una sesión que se abre y se cierra sola
const legacy = new SabreLegacy({ environment: 'sandbox', credentials });
const counts = await legacy.withSession((session) => session.queue.count());
```

[Read in English](./README.md)

> **Proyecto independiente.** `sabre-client` no es un producto oficial de Sabre y no está
> afiliado ni respaldado por Sabre. Sabre es una marca de su titular.

> **`0.3.0` es una reescritura completa, no una actualización incremental de `0.2.4`.**
> Tiene otra arquitectura: un cliente REST `Sabre` con un `AuthManager` que gestiona el token,
> una jerarquía de errores tipada, un logger inyectable con redacción obligatoria y solo Web
> Standard APIs, para correr en cualquier runtime de servidor. El código escrito para `0.2.4`
> no funciona sin cambios. Las versiones anteriores siguen publicadas tal como están.

## Estado

Desde la `0.11.0`, las versiones nuevas salen primero con el dist-tag `next`, mientras se prueban; `latest` sigue en la `0.9.3`.
Cubre el Tier 1 y el Tier 2 del flujo de Air Booking por REST, el Tier 3 (sesiones SOAP y colas) y
el Tier 4: actividad de colas, historial del PNR, la cola de mensajes `S`, `selection` en `list` y
`onRawRequest`, además de los filtros de cola de la `0.6.0`. La `0.7.0` suma la emisión y el void
de boletos ([Emitir y anular boletos](#emitir-y-anular-boletos)), las ventas del día
([Ventas del día](#ventas-del-día)) y un fake REST de reservas y emisión en
`sabre-client/testing`. Trae un cambio incompatible, en el void (ver
[Actualizar desde la 0.6](#actualizar-desde-la-06)). La `0.8.0` suma la búsqueda de PNR por fecha
de modificación ([Buscar PNR por fecha de modificación](#buscar-pnr-por-fecha-de-modificación)) y
su fake, sin cambios incompatibles. La `0.9.0` suma `session.reservation.confirmAirSegments` y
`removeAirSegments` ([Confirmar un cambio de horario](#confirmar-un-cambio-de-horario)) y su fake,
también sin cambios incompatibles. La `0.9.1` suma los `seats` de `session.reservation.history` y cambia los metadatos del
paquete y este README. La `0.10.0` suma `sabre.tickets.void`
([Anular sin cancelar](#anular-sin-cancelar)) y su fake, y varios casos de una emisión, un void o un
cambio del PNR que pudieron haberse hecho, o no, ahora lanzan `SabreUncertainOutcomeError`: ver
[Actualizar desde la 0.9](#actualizar-desde-la-09). La `0.11.0` reúne los cambios incompatibles
conocidos antes de la `1.0.0`: un timeout por defecto de 80 s por intento HTTP, 12 exports quitados o
renombrados y los mensajes del SDK en inglés. También suma `isSabreError`, y el fake cubre el flujo
desde la búsqueda hasta el void. Ver [Actualizar desde la 0.10](#actualizar-desde-la-010) y el
[CHANGELOG](./CHANGELOG.md).

```sh
npm install sabre-client@next   # la versión en pruebas
npm install sabre-client        # 0.9.3
```

El paquete sigue en `0.x`: una versión minor puede traer cambios incompatibles, y el
[CHANGELOG](./CHANGELOG.md) los marca. Ver [Política de versiones](#política-de-versiones).

### Actualizar desde la 0.10

Si vienes de la `0.9.3` o de una anterior, lee también [Actualizar desde la 0.9](#actualizar-desde-la-09)
y las secciones más viejas que te toquen: cada una cubre solo su propio paso.

| Qué cambia | Te afecta si |
| - | - |
| [Timeout de 80 s por intento](#timeout-de-80-s-por-intento) | Haces llamadas sin `signal`, o alguna tarda más de 80 s |
| [Exports quitados y renombrados](#exports-quitados-y-renombrados) | Importas alguno de los 12 nombres de la tabla |
| [Mensajes en inglés](#mensajes-en-inglés) | Comparas el texto de un error, de un aviso o de un log |
| [Valores de `leaks()` en inglés](#valores-de-leaks-en-inglés) | Comparas lo que devuelve `leaks()` |
| [Tu propio `fetch` y el fake](#tu-propio-fetch-y-el-fake) | Pasas un `fetch`, o pruebas con `sabre-client/testing` |

TypeScript detecta los exports quitados, los valores nuevos de `QueueFakeCommand` y
`QueueFake.ticketing` en el fake y, en código con tipos, los valores de `leaks()`, pero no los cambios
de comportamiento. En JavaScript, importar una de las cuatro constantes quitadas falla al cargar el
módulo.

#### Timeout de 80 s por intento

Cada intento HTTP ahora vence a los 80 s, por REST y por SOAP. Hasta la `0.10`, un request sin
`signal` esperaba para siempre. Si algo tuyo tarda más (un comando de host lento, por ejemplo), sube
`timeoutInMs` en esa llamada o en el cliente:

```ts
// 0.10: esperaba lo que hiciera falta
await session.command(entry);

// 0.11: 80 s por defecto; esta llamada puede tardar hasta 3 minutos
await session.command(entry, { timeoutInMs: 180_000 });

// El comportamiento anterior, en todo el cliente
const sabre = new Sabre({ environment, credentials, timeoutInMs: Infinity });
```

Un timeout no siempre es el mismo error, así que revisa qué hace tu `catch`:

- **Una lectura REST** se reintenta y después lanza `SabreGatewayError`. Con los valores por defecto,
  una que siempre se cuelga tarda hasta 323.5 s en fallar.
- **Una lectura en una sesión SOAP** lanza `SabreGatewayError` al primer timeout, y la sesión puede no
  servir para la llamada siguiente: ciérrala y abre otra.
- **Abrir una sesión** (`openSession`, `withSession`) que vence lanza `SabreGatewayError` con
  `retryable: false`. Sabre pudo haberla abierto y no se puede cerrar: cuenta para el límite de 50
  hasta que expire. No la reabras en bucle.
- **Una emisión, un void o un cambio del PNR** (`tickets.fulfill`, `tickets.void`, `booking.cancel`
  con `VOID`, y la actualización de `reservation.confirmAirSegments` y `removeAirSegments`) lanza
  `SabreUncertainOutcomeError` con `reason: 'TRANSPORT'`. Verifica antes de reintentar.
- **Cualquier otra escritura**, como `booking.create` o `queue.place`, lanza `SabreGatewayError` con
  `retryable: false`. Sabre pudo haberla hecho: compruébalo antes de repetirla.

La tabla completa está en [Timeouts](#timeouts).

#### Exports quitados y renombrados

| Antes | Usa en su lugar |
| - | - |
| `Ref` | `DescriptorRef`, el mismo tipo |
| `RawFulfillTicketsResponse` | `FulfillTicketsResponse`; para el `body` crudo, un tipo tuyo |
| `RawVoidTicketsResponse` | `VoidTicketsResponse`; para el `body` crudo, un tipo tuyo |
| `RawSeatAvailabilityRs` | `GetSeatsResponse`; para el `body` crudo, un tipo tuyo |
| `BookingResponseError`, `CreateBookingResponseError`, `SeatAvailabilityIssue` | `SabreBusinessError` y `SabreWarning`; para el `body` crudo, un tipo tuyo |
| `PricedSeat` | Sin reemplazo: era un dato interno de `buildBookingFlightDetails` |
| `UPDATE_RESERVATION_SERVICE` | `'updateReservation'` |
| `CONFIRM_AIR_SEGMENTS_OPERATION` | `'reservation.confirmAirSegments'` |
| `REMOVE_AIR_SEGMENTS_OPERATION` | `'reservation.removeAirSegments'` |
| `TRIP_SEARCH_MAX_ITEMS` | Omite `maxItems` para pedir el máximo |

Si lees la respuesta cruda, declara solo los campos que usas:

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

#### Mensajes en inglés

Los mensajes de los errores y avisos del SDK, y los textos de sus logs, estaban en español y ahora
están en inglés. Las clases, `code`, `reason`, los nombres de los eventos del logger y los textos que
vienen de Sabre no cambian. No compares mensajes, que pueden cambiar en cualquier versión:

```ts
try {
  await sabre.booking.get({ confirmationId });
} catch (error) {
  // 0.10, ya no coincide: error.message.includes('fallo de red')
  // 0.11, en una lectura REST: un fallo de red, un timeout, un 5xx…
  if (error instanceof SabreGatewayError && error.retryable) scheduleRetry();
  else throw error;
}
```

Un `SabreGatewayError` por un fallo de red o un timeout no trae `status`, pero eso solo no basta para
identificarlo: una respuesta no reconocida en `reporting.dailySalesSummary` o en
`reservation.searchByUpdateDate` tampoco lo trae.

#### Valores de `leaks()` en inglés

`'secreto'` ahora es `'secret'`, `'localizador'` es `'locator'`, `'nombre'` es `'name'` y
`'línea del PNR'` es `'pnrLine'`. `'token'` no cambia. Si solo compruebas que la lista está vacía, no
hay nada que cambiar.

```ts
// 0.10: anonymizer.leaks(text).includes('secreto')
const hasSecret = anonymizer.leaks(text).includes('secret');
```

#### Tu propio `fetch` y el fake

- **Un `fetch` propio siempre recibe un `signal`**, también cuando la llamada no lleva uno (salvo con
  `timeoutInMs: Infinity`), y nunca es el que pasaste: es uno del SDK, que se aborta con el tuyo (con
  el mismo `reason`) o con el timeout. Un test que compare las opciones exactas de `fetch`, o la
  identidad del `signal`, tiene que cambiar.
- **Un abort de tu `signal` rechaza la llamada enseguida**, aunque tu `fetch` lo ignore. Ese `fetch`
  puede seguir corriendo cuando recibes el error.
- **En el fake, `booking.get` devuelve los vuelos y asientos que mandaste a `booking.create`**, con
  `startDate` en la primera salida. Si un test espera `XX100`, `XX101`…, cámbialo a los vuelos que
  reserva. Las reservas sembradas en `bookings` no cambian.
- **`QueueFakeCommand` tiene tres valores nuevos**: `bargainFinderMax`, `revalidateItinerary` y
  `getSeats`. Un `switch` exhaustivo sobre él deja de compilar hasta que los agregues. Un objeto tuyo
  con el tipo `QueueFake` también necesita el miembro nuevo `ticketing`.

### Actualizar desde la 0.9

- **Hay más casos inciertos.** `tickets.fulfill`, `tickets.void` y `booking.cancel` con
  `flightTicketOperation: 'VOID'` lanzan `SabreUncertainOutcomeError`, en vez de un error crudo, un
  `SabreBusinessError`, un `SabreGatewayError` o un éxito, cuando Sabre pudo haber emitido o
  anulado: un abort o un timeout de tu `signal` después de enviar el request (`ABORTED`), un corte
  de la conexión al leer (`TRANSPORT`), cualquier `5xx`, un `4xx` del gateway que no sea `400`, `401`, `403` ni
  `429`, y un `200` que no lo aclara (`UNPARSEABLE`, `PARTIALLY_APPLIED`).
  `reservation.confirmAirSegments` y `removeAirSegments` hacen lo mismo con cualquier error después
  de enviar el cambio. Si atrapas `TimeoutError`, `SabreBusinessError` o `SabreGatewayError`
  alrededor de estas llamadas, atrapa también `SabreUncertainOutcomeError` y verifica antes de
  reintentar (ver [Anular](#anular)).
- **Un `429` del gateway en estas llamadas trae `retryable: false`.** El SDK nunca lo reintentó,
  pero el código que leía `retryable` pudo haber emitido o anulado de nuevo.

### Actualizar desde la 0.6

- **Un void que pudo no haberse hecho lanza.** Con `flightTicketOperation: 'VOID'`,
  `booking.cancel` ya no devuelve `END_TRANSACTION_PROBLEM` como aviso: lanza
  `SabreUncertainOutcomeError`, igual que con un fallo de red, un `5xx`, un cuerpo ilegible o un
  abort con el request ya mandado. Atrápalo y verifica con `sabre.booking.get` antes de
  reintentar (ver [Anular](#anular)). Un cancel sin `VOID` no cambia.

### Actualizar desde la 0.4

- **`pcc` ya no está en la config.** Pasarlo a `new Sabre` o a `new SabreLegacy` da un error de
  tipos, y en JavaScript se ignora. El PCC con el que te autenticas va en `credentials` (ver
  [Credenciales](#credenciales)); otro PCC se pasa en cada operación, como `targetPcc` en REST o
  `pcc` en las operaciones de colas.
- **`QueueRef` puede ser un `string`.** Una cola alfabética como `'S'` es `'S'`, y `count` y
  `place` la devuelven así en lugar de `{ name: 'S' }`. El código que hace
  `typeof q === 'number' ? … : q.name` tiene que manejar el caso `string`.
- **Un `QueueStep` que no terminó tiene `kind`.** Revisa `step.kind === 'pnr'` antes de leer
  `step.item`; `kind: 'message'` trae un mensaje de la cola `S`.

El Tier 1 cubre el flujo básico de Air Booking por REST:

| Paso | Servicio | Método |
| - | - | - |
| Autenticación | OAuth Token Create v3 / v2 | automática |
| Búsqueda | Bargain Finder Max v5 | `sabre.air.bargainFinderMax` |
| Revalidación | Revalidate Itinerary v5 | `sabre.air.revalidateItinerary` |
| Reserva | Create Booking (Booking Management API v1, ATPCO por `flightDetails`) | `sabre.booking.create` |
| Gestión de la reserva | Get Booking y Cancel Booking (Booking Management API v1) | `sabre.booking.get`, `sabre.booking.cancel` |

Emisión (flujo W4, `0.7.0`):

| Paso | Servicio | Método |
| - | - | - |
| Emisión | Fulfill Flight Tickets (Booking Management API v1) | `sabre.tickets.fulfill` |
| Verificación | Get Booking | `sabre.tickets.verify` |
| Void, y cancelar la reserva | Cancel Booking con `flightTicketOperation: 'VOID'` | `sabre.booking.cancel` |
| Void, sin cancelar la reserva | Void Flight Tickets (Booking Management API v1) | `sabre.tickets.void` |

El Tier 2 agrega la elección de asiento:

| Paso | Servicio | Método |
| - | - | - |
| Mapa de asientos | Get Seats v3 (`byReservationPayload` y `byPnrLocator`) | `sabre.air.getSeats` |

El Tier 3 agrega el cliente SOAP `SabreLegacy`, con una sesión stateful y Queue Management (ver
[Sesiones SOAP y colas](#sesiones-soap-y-colas-sabrelegacy)):

| Paso | Servicio | Método |
| - | - | - |
| Sesión | `SessionCreateRQ` 2.0.0 / 1.0.0, `OTA_PingRQ`, `SessionCloseRQ` | `legacy.withSession`, `legacy.openSession` |
| Colas | Get Queue Count, Get Queue Activity, Access Queue, Place Queue Message | `session.queue.count`, `activity`, `list`, `access`, `ignore`, `remove`, `place`, `exit`, `process` |
| Párrafo de cola | — (función pura) | `parseQueueParagraph`, `parseQueuePlaceRemark`, `resolveHostDate` |
| Historial del PNR | `TravelItineraryHistoryLLSRQ` 2.4.0 | `session.reservation.history` |
| Búsqueda de PNR por fecha de modificación | `Trip_SearchRQ` 4.5.0 (Search For Itineraries, `0.8.0`) | `session.reservation.searchByUpdateDate` |
| Confirmar un cambio de horario | `GetReservationRQ` / `UpdateReservationRQ` 1.19.0 (`CONFIRM-ALL`, `ProductUpdate op="D"`), `IgnoreTransactionLLSRQ` 2.0.0 | `session.reservation.confirmAirSegments`, `removeAirSegments` |
| Comandos de host | `SabreCommandLLSRQ` 2.0.0 | `session.command` |
| Ventas del día | `TKT_TravelAgencyReportsRQ` / `DailySalesSummaryRQ` 1.2.2 (el «Summary» del DQB) | `session.reporting.dailySalesSummary` |

Planeado después de `0.5.0`: Get Ancillaries (solo NDC).

## Requisitos

- Node.js `>=22.12`, o un runtime edge de servidor con `fetch` y `crypto.subtle`
  (Cloudflare Workers, Vercel Edge Functions, Deno Deploy). El paquete usa solo Web Standard
  APIs.
- Solo ESM.
- **Nunca lo corras en un navegador.** Tus credenciales de Sabre quedarían expuestas a
  cualquiera con las devtools. Las utilidades que no necesitan credenciales, como `sabreCommandLength`,
  `isMessageQueue` o `parseQueueParagraph`, sí se pueden usar ahí: los bundlers dejan fuera el resto
  del SDK.

## Política de versiones

- **Hoy el paquete está en `0.x`.** La `1.0.0` todavía no se publicó y, hasta que salga, una
  versión minor puede traer cambios incompatibles. El [CHANGELOG](./CHANGELOG.md) los marca
  con **BREAKING**, o con **Behavior change** cuando un comportamiento nuevo puede romper código que
  contaba con el anterior.
- **SemVer desde la `1.0.0`.** A partir de esa versión, el paquete sigue
  [Semantic Versioning](https://semver.org/spec/v2.0.0.html): un cambio incompatible exige una
  versión major nueva.
- **Node.js.** El mínimo es `>=22.12`. Dejar de admitir una versión de Node.js que ya llegó a su fin de
  vida no se trata como un cambio incompatible y puede salir en una versión minor.
- **Deprecación.** Un método o tipo que se va a quitar se marca `@deprecated` en una versión `1.x`
  y no se quita hasta la siguiente major.
- **Solo ESM.** No hay build CommonJS.
- **TypeScript.** Las subrutas `sabre-client/testing` y `sabre-client/anonymize` necesitan
  `moduleResolution` en `node16`, `nodenext` o `bundler`. `node10` (también escrito `node`) no
  tiene soporte en ellas.

## Configuración

El SDK nunca lee variables de entorno. La configuración se pasa explícitamente:

```ts
import { Sabre } from 'sabre-client';

const sabre = new Sabre({
  environment: 'sandbox', // 'sandbox' (CERT) o 'production'
  credentials: {
    clientId: process.env.SABRE_CLIENT_ID!,
    clientSecret: process.env.SABRE_CLIENT_SECRET!,
    username: '<user>-<PCC>-AA', // usuario EPR ya armado (ver Credenciales abajo)
    password: process.env.SABRE_PASSWORD!,
  },
});
```

| Opción | Default | Descripción |
| - | - | - |
| `environment` | requerido | `'sandbox'` → `api.cert.platform.sabre.com`, `'production'` → `api.platform.sabre.com` |
| `authVersion` | `'v3'` | Versión de OAuth Token Create. `'v3'` necesita `clientId`, `clientSecret`, `username` y `password`; `'v2'` solo el `username` EPR (`V1:<user>:<PCC>:AA`) y el `password` |
| `credentials` | requerido | Ver arriba |
| `logger` | ninguno | Cualquier objeto con `debug`, `info`, `warn` y `error` (ver [Logging](#logging)) |
| `retry` | `{ maxRetries: 3, baseDelayMs: 500 }` | Política de reintentos del cliente; cada request puede pisarla |
| `timeoutInMs` | `80000` | Timeout de cada intento HTTP, en milisegundos; cada request puede pisarlo, e `Infinity` lo desactiva (ver [Timeouts](#timeouts)) |
| `fetch` | `fetch` global | `fetch` propio (proxies, tests, otros runtimes) |
| `tokenStore` | solo en memoria | Comparte el token entre procesos (ver [Reutilizar el token](#reutilizar-el-token)) |

### Credenciales

Hay **un solo juego de credenciales** para REST y SOAP: el mismo objeto `credentials` sirve para
`Sabre` y para `SabreLegacy`. Trae el usuario EPR, su PCC y su domain, el password del EPR y, de
forma opcional, el `clientId`/`clientSecret` de la app. La versión de OAuth solo cambia cómo se
escribe el `username` del EPR: `<user>-<PCC>-<domain>` (v3) o `V1:<user>:<PCC>:<domain>` (v2).

`buildCredentials` arma ese objeto a partir de las partes, así que no necesitas conocer ninguno de
los dos formatos. No lee variables de entorno y lanza un `TypeError` si algo no es válido:

```ts
import { Sabre, SabreLegacy, buildCredentials } from 'sabre-client';

const credentials = buildCredentials({
  authVersion: 'v3', // por defecto; 'v2' → `V1:<user>:<PCC>:<domain>`
  user: process.env.SABRE_USERNAME!, // solo el usuario EPR
  pcc: process.env.SABRE_PCC!, // el PCC al que pertenece el EPR
  domain: process.env.SABRE_DOMAIN || undefined, // 'AA' por defecto
  password: process.env.SABRE_PASSWORD!,
  clientId: process.env.SABRE_CLIENT_ID!, // obligatorio con v3; con v2, los dos o ninguno
  clientSecret: process.env.SABRE_CLIENT_SECRET!,
});

const sabre = new Sabre({ environment: 'sandbox', credentials });
const legacy = new SabreLegacy({ environment: 'sandbox', credentials });
```

El objeto que devuelve `buildCredentials` lleva su `authVersion`, así que la config no necesita
repetirlo: con `authVersion: 'v2'` en `buildCredentials`, `{ environment, credentials }` ya es una
config v2. Si también pasas `authVersion` en la config, tiene que coincidir; si no, el cliente lanza
un `TypeError`. Las credenciales que armas a mano no llevan `authVersion`, así que con v2 la config
sigue necesitando `authVersion: 'v2'`. Si la versión solo se conoce en runtime (por ejemplo, leída
de una variable de entorno a un `BuildCredentialsOptions`), el resultado de `buildCredentials`
también va directo a la config, sin `authVersion` en ella.

El PCC de las credenciales es con el que te autenticas. Trabajar en otro PCC no requiere otro
juego de credenciales: se pasa en cada operación, como `targetPcc` en `booking.create`, `get` y
`cancel`, o como `pcc` en las operaciones de colas.

### Autenticación

Nunca pides el token tú. El cliente lo obtiene en la primera llamada, lo cachea, lo renueva
alrededor de una hora antes de que expire y comparte una sola petición en vuelo entre llamadas
concurrentes. Si Sabre rechaza un token con `401`, el cliente obtiene uno nuevo y reintenta esa
request una vez.

## Reservar un vuelo

El flujo completo del Tier 1: buscar, revalidar el itinerario elegido y reservarlo.

```ts
import { Sabre, buildRevalidateItineraryRequest, buildBookingFlightDetails } from 'sabre-client';

const sabre = new Sabre({ environment: 'sandbox', credentials });

// 1. Buscar con Bargain Finder Max. El request es el body que documenta Sabre.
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

// Las respuestas llegan con las referencias ya resueltas: cada itinerario trae sus tramos,
// horarios y tarifas en línea, sin tener que buscar por `ref`.
const group = found.itineraryGroups[0]!;
const itinerary = group.itineraries[0]!;

// 2. Revalidar el itinerario elegido (disponibilidad y precio, sin retener inventario).
const revalidated = await sabre.air.revalidateItinerary(
  buildRevalidateItineraryRequest({ search, group, itinerary }),
);
const confirmedGroup = revalidated.itineraryGroups[0]!;
const confirmed = confirmedGroup.itineraries[0]!;

// 3. Reservarlo por el camino ATPCO (`flightDetails`).
const booking = await sabre.booking.create({
  flightDetails: buildBookingFlightDetails({ group: confirmedGroup, itinerary: confirmed }),
  travelers: [{ givenName: 'JANE', surname: 'DOE', passengerCode: 'ADT' }],
  contactInfo: { emails: ['jane@example.com'], phones: ['5550000000'] },
});

console.log(booking.confirmationId); // localizador del PNR
```

`buildBookingFlightDetails` convierte el itinerario revalidado en el bloque `flightDetails` de
Create Booking. Sabre no documenta ese mapeo y todavía no se comprobó con una reserva real en
sandbox, así que revisa el request antes de depender de él.

`sabre.booking.create` **nunca se reintenta automáticamente**, porque no es idempotente. Si
Sabre crea la reserva con avisos o errores no fatales, la llamada no lanza: revisa
`booking.warnings` y `booking.errors`.

`sabre.booking.get` lee una reserva por `confirmationId`. A diferencia de Create Booking, la
respuesta trae los campos de la reserva en el primer nivel (`bookingId`, `flights`,
`travelers`, …), tal como la define Sabre. Usa `returnOnly` para pedir solo las secciones que
necesitas; además, la llamada es más rápida. El resultado trae también `respondedAt`, el
`timestamp` de Sabre en ISO 8601 (UTC salvo que Sabre mande una zona explícita), cuando Sabre lo
manda en un formato reconocido:

```ts
const pnr = await sabre.booking.get({
  confirmationId: booking.confirmationId,
  returnOnly: ['FLIGHTS', 'TRAVELERS'],
});
```

Solo lanza `SabreBusinessError` si no hay reserva (por ejemplo, `BOOKING_NOT_FOUND`). Si la
reserva existe, los problemas parciales vuelven en `pnr.warnings` y `pnr.errors`; una reserva
sin emitir suele traer el aviso `RESOURCE_UNAVAILABLE` porque todavía no tiene fare rules. Es
una lectura, así que los fallos transitorios se reintentan.

`sabre.booking.cancel` cancela la reserva entera (`cancelAll: true`) o productos concretos por
el `itemId` que devuelve `get`:

```ts
await sabre.booking.cancel({ confirmationId: booking.confirmationId, cancelAll: true });
await sabre.booking.cancel({ confirmationId: pnr.bookingId, flights: [{ itemId: '2' }] });
```

Como `create`, **nunca se reintenta automáticamente**. Las combinaciones que Sabre siempre
rechaza (`cancelAll` junto con listas, ni `cancelAll` ni listas, `offerItemId` junto con
`flightTicketOperation`) lanzan un `TypeError` antes de enviar nada. Si Sabre responde
`NO_ITEMS_CANCELLED`, la llamada lanza `SabreBusinessError` aunque Sabre lo mande como aviso,
porque no se canceló nada; los errores que explican el motivo están en `error.errors`. Sin
`VOID`, el aviso `END_TRANSACTION_PROBLEM` significa que la confirmación sigue pendiente: verifica
el resultado con `sabre.booking.get`. Con `VOID`, lanza: ver [Anular](#anular).

Toda request acepta un `AbortSignal` y su propio `timeoutInMs` (ver [Timeouts](#timeouts)). Las
búsquedas aceptan además una política de reintentos propia:

```ts
await sabre.air.bargainFinderMax(search, { signal, timeoutInMs: 30_000, retry: { maxRetries: 1 } });
```

## Emitir y anular boletos

`sabre.tickets.fulfill` emite los boletos (y EMD) de una reserva con su PQ guardado (Fulfill
Flight Tickets). **Mueve dinero y nunca se reintenta**, ni siquiera tras un fallo de red; pasar
`retry.maxRetries` distinto de 0 lanza `TypeError` sin llamar a Sabre.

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
    // Hay boletos emitidos y faltan otros: guarda estos y verifica antes de completar.
  }
} catch (error) {
  if (!(error instanceof SabreUncertainOutcomeError)) throw error; // no se emitió
  const check = await sabre.tickets.verify({
    confirmationId,
    knownTickets,
    expectedTickets: error.tickets.map((ticket) => ticket.number),
  });
  // check.status: 'issued' | 'notCommitted' | 'notFound'
}
```

El SDK manda `acceptPriceChanges: false` y `priceQuoteExpirationMethod: 'Quit'` salvo que pases
otros valores: una emisión automática nunca paga un precio que nadie vio. Con un precio nuevo,
Sabre responde `PRICE_MISMATCH`.

Hay cuatro desenlaces:

| Desenlace | Qué recibes | Qué hacer |
| - | - | - |
| Emitido | `status: 'issued'`: hay boletos, ninguno con `isCommitted: false`, y no se reporta que falte nada. `isCommitted` puede no venir fuera de ATPCO (p. ej. NDC) | Guardar `tickets` |
| Parcial | `status: 'partial'`: algunos boletos, y `PARTIAL_FULFILLMENT` o un error | Guardar los emitidos y verificar antes de completar |
| No emitido | `SabreBusinessError` (`PRICE_MISMATCH`, `BOOKING_FULFILLED`…) o `SabreGatewayError` (400, 401, 403, 429) | Corregir la causa; no se emitió nada |
| Incierto | `SabreUncertainOutcomeError`, con `reason`, `confirmationId`, `tickets` y `cause` | Verificar con `tickets.verify` antes de pensar en reintentar |

> [!WARNING]
> **`partial` no es una emisión completa**: hay pasajeros sin boleto. No vuelvas a emitir a
> ciegas: los boletos emitidos son reales, y un segundo fulfill puede dar `BOOKING_FULFILLED` o
> emitir dos veces. Verifica primero.

- **Incierto** cubre `UNABLE_TO_RETRIEVE_TICKETS`, `FULFILLMENT_NOT_CONFIRMED`,
  `INTERNAL_SERVER_TIMEOUT` (salvo que Sabre diga que no emitió boletos nuevos),
  `DOWNLINE_SERVICE_ERROR`, `PAYMENT_CARD_ISSUE`, un fallo de red o el [timeout](#timeouts) del SDK
  (los dos, `TRANSPORT`), un `5xx`, cualquier otro `4xx`
  del gateway (`404`, `408`, `409`, `499`…: `reason: 'UNPARSEABLE'`, con el `SabreGatewayError`
  en `cause`), un cuerpo ilegible o cortado, y un abort con el request ya mandado (`ABORTED`, con
  el motivo del `signal` en `cause`: el `AbortError`, el `TimeoutError` de
  `AbortSignal.timeout(ms)` o uno propio). Un abort antes de mandarlo se propaga tal cual, igual
  que un `5xx` o un fallo de red al pedir el token si el fulfill nunca se mandó: no se emitió nada.
- Un `429` de Fulfill sale con `retryable: false`, como todo rechazo aquí: la emisión nunca se
  reintenta sola. Un `429` al pedir el token, si el fulfill nunca se mandó, sigue con
  `retryable: true`.
- Con `reason: 'NOT_COMMITTED'`, `tickets` trae los boletos que Sabre devolvió con
  `isCommitted: false`. **Esos boletos existen**, aunque el PNR todavía no los muestre: no vuelvas
  a emitir.
- Los errores de configuración del PCC (comisión, impresora, Secure Flight) llegan como
  `DOWNLINE_SERVICE_ERROR` y se tratan como incierto (CERT).
- `BOOKING_FULFILLED` quiere decir que la reserva ya tiene boletos, **no** que sean de esta
  emisión: verifica.

`sabre.tickets.verify` lee la reserva con Get Booking y nunca emite. Mira el `ticketStatusCode`
de cada boleto (`TE`, `ME` o `TO` están vigentes, `TV` está anulado), no `isTicketed`, que sigue
en `true` después de un void:

- `issued`: hay boletos vigentes nuevos (fuera de `knownTickets`), y están todos los
  `expectedTickets`.
- `notCommitted`: faltan `expectedTickets` en el PNR (un *ghost ticket*). Están emitidos: no
  vuelvas a emitir.
- `notFound`: ningún boleto vigente nuevo. **No prueba que no se haya emitido**: el guardado en el
  PNR puede tardar. Espera y verifica otra vez, y en producción revisa también las ventas del día
  ([Ventas del día](#ventas-del-día), por `pnrLocator`) antes de reintentar.

Si emitiste con `targetPcc` en `fulfill`, pasa el mismo `targetPcc` a `verify`.

### Anular

Para anular y cancelar la reserva, usa `sabre.booking.cancel` con `flightTicketOperation: 'VOID'`;
para anular sin cancelarla, [`sabre.tickets.void`](#anular-sin-cancelar). Con `cancelAll` y
`HALT_ON_ERROR`, una sola llamada anula los boletos y cancela la reserva, y `voidedTickets` trae
los números anulados (CERT):

```ts
const result = await sabre.booking.cancel({
  confirmationId,
  cancelAll: true,
  flightTicketOperation: 'VOID',
  errorHandlingPolicy: 'HALT_ON_ERROR',
});
result.voidedTickets; // ['0060000000001']
```

- **Un void no se puede deshacer.** Un fallo de red, un `5xx`, un `4xx` del gateway que no sea
  `400`, `401`, `403` ni `429` (`404`, `408`, `409`, `499`…: `reason: 'UNPARSEABLE'`), un cuerpo
  ilegible o cortado, un abort o un timeout con el request ya mandado, y un `200` que no lo aclara
  (abajo) lanzan `SabreUncertainOutcomeError` (`operation: 'booking.cancel'`): no se sabe si se
  anularon los boletos. `400`, `401`, `403` y `429` lanzan `SabreGatewayError` con
  `retryable: false`: no se anuló nada. Verifica con `sabre.booking.get` antes de reintentar: en `flightTickets`, un boleto
  anulado tiene `ticketStatusCode: 'TV'`. No uses `tickets.verify`, que responde si se emitió.
- Un `200` no aclara el void en estos casos:
  - `END_TRANSACTION_PROBLEM` o `INTERNAL_SERVER_TIMEOUT`, solos o con otro error. Si hay un error
    de Sabre, va en `cause` como `SabreBusinessError`;
  - un error junto con `voidedTickets`: `PARTIALLY_APPLIED`. **Los boletos de `tickets` están
    anulados**, y el error va en `cause`;
  - sin `voidedTickets` y con cualquier cosa que no sea un rechazo (punto siguiente):
    `DOWNLINE_SERVICE_ERROR` con su propia `reason`, y el resto `UNPARSEABLE`, con el error de Sabre
    en `cause` si lo hay. Aquí entran `UNABLE_TO_VOID_TICKET` solo (otros boletos de la reserva
    pudieron quedar anulados), un `200` vacío y uno solo con avisos.
- Sin `voidedTickets`, un `200` es un rechazo (`SabreBusinessError`, no se anuló nada) solo si Sabre
  dice que no hizo nada (`NO_ITEMS_CANCELLED`, `NO_TICKETS_VOIDED`) o si todos los errores son de
  categoría `BAD_REQUEST` o `RESOURCE_NOT_FOUND`. Los avisos también cuentan, porque Sabre informa
  así algunos fallos: junto a un error de validación, cualquier aviso menos `CLOSE_SESSION_WARNING`
  lo hace incierto. También algo ilegible en `errors` o en `voidedTickets`. `SYSTEM_SLOW_DOWN` es
  incierto **siempre**, también con `NO_ITEMS_CANCELLED`: Sabre dice que la operación pudo
  completarse en parte.
- Si falla la petición del token y el void nunca se mandó, sale el error original (por ejemplo,
  `SabreGatewayError`), no un incierto. Lo mismo vale para `tickets.fulfill`.
- **Revisa `warnings` aunque no lance.** `voidedTickets` junto con un aviso se devuelve como éxito,
  y puede haber boletos todavía vigentes: `voidedTickets` solo trae los anulados. Busca
  `UNABLE_TO_VOID_TICKET`, con `errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL'`, y
  `DOWNLINE_SERVICE_ERROR`, con cualquier política.
- **En `booking.cancel`, `SabreUncertainOutcomeError` solo sale con
  `flightTicketOperation: 'VOID'`.** Un cancel sin
  `VOID` sigue como antes: `END_TRANSACTION_PROBLEM` llega como `SabreWarning` en `warnings`, un
  `5xx` o un fallo de red lanzan `SabreGatewayError`, y un abort lanza el `AbortError` tal cual,
  todo sin reintento automático. Ese cancel igual pudo haberse hecho: trata esos casos como
  inciertos y verifica con `booking.get` antes de reintentar. Repetir un cancel sobre una reserva
  ya vacía lanza `NO_ITEMS_CANCELLED`.
- `VOID` sobre una reserva sin boletos lanza `NO_ITEMS_CANCELLED` con `UNABLE_TO_VOID_TICKET` y
  **no cancela nada**. Para una reserva que nunca se emitió, cancela sin `VOID`.
- Una venta anulada sigue en las ventas del día como `SALE` con `documentStatusCode: 'V'`, y no
  cuenta en `totals` (CERT).

#### Anular sin cancelar

`sabre.tickets.void` (Void Flight Tickets) anula boletos y **deja viva la reserva**, para volver a
emitir sobre el mismo PNR. Recibe `tickets` (de 1 a 12 números distintos, todos de la misma
reserva) o `confirmationId` (todos los boletos de la reserva), nunca los dos:

```ts
const result = await sabre.tickets.void({ tickets: ['0060000000001'], targetPcc });
result.status; // 'voided'
result.voidedTickets; // ['0060000000001']

const booking = await sabre.booking.get({ confirmationId });
booking.flightTickets?.[0]?.ticketStatusCode; // 'TV'; isTicketed sigue en true
```

- **No se puede deshacer y nunca se reintenta.** Pasar `retry.maxRetries` distinto de 0 lanza un
  `TypeError` sin llamar a Sabre, igual que mandar `tickets` con `confirmationId` o un boleto
  repetido: dos entradas con los mismos 13 caracteres, aunque cambie el sufijo `/NN`.
- **Rechazado, no se anuló nada**: un `200` sin `voidedTickets` lanza `SabreBusinessError` con la
  misma regla que `booking.cancel`, arriba, y un caso más: `UNABLE_TO_VOID_TICKET` cuando pediste
  **un solo boleto** por número. El habitual es `NO_TICKETS_VOIDED`, que Sabre manda como aviso; la
  causa está en `error.errors`.
- `status` es `'voided'` si se anularon todos los boletos pedidos. Es `'partial'` solo con
  `errorHandlingPolicy: 'ALLOW_PARTIAL_CANCEL'`, cuando faltó alguno. Sabre puede avisarlo en
  `warnings` como `UNABLE_TO_VOID_TICKET`, o no: compara tu lista con `voidedTickets`.
- Por `confirmationId` el SDK no sabe cuántos boletos había, así que `'partial'` depende de ese
  aviso. Si `warnings` trae otros, `'voided'` no confirma que no faltara alguno: revísalo con
  `booking.get`.
- Los casos inciertos de arriba, `4xx` del gateway incluidos, lanzan `SabreUncertainOutcomeError`
  con `operation: 'tickets.void'`, y también estas respuestas con HTTP 200. El
  `SabreBusinessError`, si lo hay, va en `cause`:

  | Respuesta | `reason` |
  | --- | --- |
  | Un error junto con `voidedTickets` | `PARTIALLY_APPLIED`, con los anulados en `tickets` |
  | Menos boletos que los pedidos, o un aviso `UNABLE_TO_VOID_TICKET` junto con `voidedTickets`, sin `ALLOW_PARTIAL_CANCEL` | `PARTIALLY_APPLIED`, con los anulados en `tickets` |
  | `END_TRANSACTION_PROBLEM` o `INTERNAL_SERVER_TIMEOUT`, aunque lleguen como aviso | Esa misma |
  | `SYSTEM_SLOW_DOWN`, aunque llegue como aviso o con `NO_TICKETS_VOIDED` | `UNPARSEABLE`, o `PARTIALLY_APPLIED` con `voidedTickets` |
  | `DOWNLINE_SERVICE_ERROR` sin `voidedTickets` | `DOWNLINE_SERVICE_ERROR` |
  | `UNABLE_TO_VOID_TICKET` sin `voidedTickets`, por `confirmationId` o con varios `tickets` | `UNPARSEABLE`: otros boletos pudieron quedar anulados |
  | Cualquier otra cosa sin `voidedTickets` que no sea un rechazo: vacía, solo con avisos, ilegible u otro error | `UNPARSEABLE` |

- Si anulas por `tickets`, el `confirmationId` del error es `''` y `requestedTickets` trae los boletos
  que pediste: usa el localizador que tengas.
- Después de **cualquier** error, revisa cada `ticketStatusCode` con `booking.get` antes de
  reintentar.
- No anula boletos NDC, y el PCC necesita AUTO-END y AUTO-ER inactivos.

## Elegir un asiento

`sabre.air.getSeats` devuelve el mapa de asientos con disponibilidad y precio. Es una sola
función para los dos endpoints de Get Seats: sin `pnrLocator` va a `byReservationPayload`
(antes de reservar), y con `pnrLocator` va a `byPnrLocator` (un PNR ya creado).

Antes de reservar, arma el request desde el itinerario revalidado con
`buildSeatAvailabilityRequest`, elige un asiento y pásalo a `buildBookingFlightDetails`:

```ts
import { buildBookingFlightDetails, buildSeatAvailabilityRequest } from 'sabre-client';

// Después del paso 2 de "Reservar un vuelo": `confirmedGroup` y `confirmed`.
const seatMap = await sabre.air.getSeats(
  buildSeatAvailabilityRequest({ group: confirmedGroup, itinerary: confirmed, currencyCode: 'USD' }),
);

// seatMaps[].segmentRef es S1, S2, … en el orden del itinerario. `occupationStatusCode: 'F'` es
// un asiento libre; uno con `offerItemRefIds` puede tener precio (offerItems[].priceDefinitionRef
// → priceDefinitions[]). Acá: el primer asiento libre del primer vuelo sin offer item.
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
    // Los dos índices empiezan en 1: primer vuelo del itinerario, primer viajero.
    seats: seat === undefined ? [] : [{ segmentIndex: 1, travelerIndex: 1, number: seat.number }],
    seatAvailability: seatMap,
  }),
  travelers: [{ givenName: 'JANE', surname: 'DOE', passengerCode: 'ADT' }],
  contactInfo: { emails: ['jane@example.com'], phones: ['5550000000'] },
});
```

Para una reserva que ya existe, pide el mapa por localizador:

```ts
const pnrSeats = await sabre.air.getSeats({ pnrLocator: booking.confirmationId! });
```

A tener en cuenta:

- **El asiento se reserva por número, solo por ATPCO.** Va en `flightDetails.flights[].seats[]`
  (`BookSeat`). `seatOffers` y el `offerId` de Get Seats son solo NDC y no están soportados.
  El helper tampoco soporta `areaPreferences` ni `changeOfGaugeSeats`.
- **Mejor asientos sin cargo.** No se sabe qué hace Sabre con un asiento cobrable pedido por
  número por ATPCO. Si pasas `seatAvailability` y el asiento elegido tiene precio,
  `sabre.booking.create` registra el aviso `sabre.booking.seat.priced` (segmento, vuelo,
  asiento, monto y moneda, sin datos del pasajero) y reserva igual.
- **Validación local.** Un número de asiento que no cumple `^[0-9]+[A-Z]$`, un `segmentIndex` o
  `travelerIndex` que no existe, o un `pnrLocator` vacío o mezclado con campos del payload
  (`segments`, `passengers`, `returnSeatMapsOnlyForSegmentRefs`) lanzan `TypeError` antes de
  enviar la request.
- **Errores.** Get Seats no tiene catálogo de errores publicado. Un `errors[]` sin mapa lanza
  `SabreBusinessError` no reintentable; con mapa, los errores y los `warnings[]` vuelven en
  `seatMap.errors` y `seatMap.warnings`. Los dos endpoints son de lectura, así que los `429` y
  `5xx` del gateway se reintentan.
- **`byPnrLocator` solo lee PNR del PCC con el que te autenticas.** Su request no tiene
  `targetPcc`, a diferencia de Create, Get y Cancel Booking. Si la reserva se creó con
  `targetPcc` en otro PCC, Sabre responde `502` con `Viewership is restricted for the PNR`,
  que llega como `SabreGatewayError`.
- **Qué está comprobado.** `byReservationPayload` se probó en producción, en solo lectura, con
  un vuelo directo y una conexión. La reserva con asiento se probó en sandbox: el asiento llega
  al PNR y `sabre.booking.get` lo devuelve en `flights[].seats[]`. `byPnrLocator` se probó en
  sandbox con una reserva hecha en el PCC con el que te autenticas: devuelve el mapa de los
  segmentos del PNR, con ids propios de Sabre para pasajero y segmento (`pnr_pax_1`,
  `segment_ancs_1`) en lugar de `P1` y `S1`. En sandbox ninguno de los dos endpoints refleja la
  ocupación: todos los asientos vienen en `F`, también el que tiene el PNR. Los precios llegan
  como número aunque el spec diga string, así que los tipos aceptan los dos.

## Sesiones SOAP y colas (`SabreLegacy`)

`SabreLegacy` es el cliente de los servicios SOAP de Sabre. Recibe la misma `SabreConfig` que
`Sabre`. Usuario, PCC y domain de la sesión salen de `credentials.username`
(`V1:<user>:<PCC>:<domain>` o `<user>-<PCC>-<domain>`). La versión de `SessionCreateRQ` sale de
las credenciales: 2.0.0 con `clientId` y `clientSecret`, 1.0.0 sin ellos. Si pasas solo uno de los
dos, o un `username` que no está en ninguno de los dos formatos, se lanza un `TypeError` al crear
el cliente.

```ts
import { SabreLegacy } from 'sabre-client';

const legacy = new SabreLegacy({
  environment: 'production',
  authVersion: 'v2',
  credentials: { username: 'V1:<user>:<PCC>:AA', password: process.env.SABRE_PASSWORD! },
});

const counts = await legacy.withSession((session) => session.queue.count());
```

### Sesiones

- **`withSession(callback)` es la forma recomendada.** Abre una sesión, se la presta al callback y
  la cierra siempre, también si el callback lanza. Devuelve lo mismo que el callback. Si el cierre
  falla, registra `sabre.session.closeFailed` y conserva el resultado o el error del callback.
- **`openSession(options?)`** sirve para controlar tú la vida de la sesión. Se cierra con
  `try { … } finally { await session.close() }`. `close()` es idempotente. Si el runtime tiene
  `Symbol.asyncDispose`, también funciona `await using`, pero los tipos no lo declaran.
- **Una sesión es exclusiva.** Sabre no admite llamadas concurrentes en una misma sesión, así que
  una segunda llamada mientras otra está en vuelo lanza `TypeError: sabre-client: session busy`
  sin llamar a la red. Las llamadas después de `close()` lanzan `session closed`.
- **Inactividad.** Sabre documenta un timeout de 15 minutos de inactividad (en producción, las
  sesiones duraron más).
  `session.idleMs` es el tiempo desde la última respuesta de Sabre, y `session.ping()` lo
  reinicia. Con `openSession({ keepAlive: true })`, el SDK manda un ping a los 13 minutos de
  inactividad. Viene apagado, porque un timer no sobrevive entre invocaciones serverless o edge.
- **Sin pool, y sin reabrir sola.** Cada `withSession` abre y cierra una sesión. Después de un
  `SabreSessionError`, la sesión queda inutilizable: las llamadas siguientes lanzan
  `session unusable` sin red, y `close()` resuelve sin red. El SDK no la reabre, porque el cursor
  de la cola ya se perdió. Volver a empezar es decisión tuya.

### Comandos de host

`session.command(command, options?)` manda un comando de host de Sabre (`SabreCommandLLSRQ` 2.0.0)
dentro de la sesión y devuelve la pantalla como texto. **Es una vía de escape**, sin tipos ni
garantías: el SDK no interpreta la pantalla, y un comando puede cambiar la configuración del PCC o
emitir boletos. El SDK no tiene una lista de comandos permitidos o bloqueados.

```ts
const screen = await legacy.withSession((session) => session.command('W/PT¥*', { idempotent: true }));
// screen.text      → 'PSGR TYPE - ON' (como lo manda Sabre, sin recortar)
// screen.warnings  → los stl:Warning, si los hay
// screen.messageId → eb:MessageId, para soporte de Sabre
// screen.respondedAt → eb:Timestamp en UTC, p. ej. '2026-11-06T17:34:16Z'
```

- **El comando va tal cual.** En este servicio, el separador `‡` de Sabre se escribe `¥`
  (`W/PT‡*` en Sabre Red es `W/PT¥*` aquí); el SDK no lo convierte.
- **La pantalla no se recorta.** Las pantallas del host van alineadas por columna y pueden empezar
  con un espacio (` 17MAR  WED…`), así que `text` es el contenido de `Response` tal cual. Si
  necesitas recortarla, hazlo tú.
- **Hasta 1023 caracteres, contados como Sabre:** `!`, `%`, `$`, `&`, `¥` y `§` cuentan 2. Un
  comando más largo lanza un `TypeError` sin llamar a la red (Sabre respondería
  `REQUEST EXCEEDED MAXIMUM LENGTH`).
- **Sabre bloquea algunos comandos por su cuenta** (`SO`, `/@`, `¤¤`, según su whitelist), aunque
  el SDK no tenga una lista propia.
- **Algunos comandos cuestan más.** `JR` y `WPNI` cuentan como búsquedas "Worldfare".
- **Las máscaras del host** se responden con los dos primeros caracteres de la máscara.
- **Prefiere una API estructurada.** Sabre pide no usar este servicio para lo que ya tiene una:
  si el SDK tiene una operación para eso, úsala.
- **Sin reintentos por defecto**, porque el SDK no distingue una lectura de un cambio. Pasa
  `{ idempotent: true }` en los comandos de solo lectura y siguen la
  [política de reintentos](#reintentos).
- **80 s por intento, como el resto del SDK**, aunque Sabre admite hasta 2 minutos. Para un comando
  más lento, súbelo en la llamada: `session.command(command, { timeoutInMs: 125_000 })`.
- **Un mensaje del host no es un error.** `DUTY CODE 9 REQUIRED` o `FORMAT` llegan en `text`. Un
  SOAP fault o un `stl:Error` lanzan, como en cualquier otra llamada de la sesión.
- Los comandos que dependen de la misma firma (`SI9` y luego `W/PT¥ON`) tienen que ir en la misma
  sesión.
- El log de debug (`sabre.session.command`) lleva solo el primer token del comando, cortado a 4
  caracteres (`W/PT`, `DC`, `*IM`), nunca el comando entero ni la pantalla. La respuesta completa
  está disponible en `onRawResponse`.

### Historial del PNR

`session.reservation.history(locator, options?)` lee el historial del PNR (Get Itinerary History,
`TravelItineraryHistoryLLSRQ` 2.4.0, el `*H` del host), una entrada por transacción:

```ts
const { transactions } = await legacy.withSession((session) => session.reservation.history('ABC123'));
// transactions[0] → { rph, createdAt: '2026-11-04T17:15', agent, agentDutyCode, pcc, aaaPcc,
//                     receivedFrom, flightSegments, seats, generalInfo, remarks, accounting }
```

- **Quién, cuándo y desde dónde**: `createdAt` (con año, sin zona horaria), el sine y el duty code
  del agente, el `pcc` de la firma, el `aaaPcc` del AAA y `receivedFrom`.
- **Qué cambió, con su `action`**: `flightSegments` con su estado en ese momento (`AS` alta, `XS`
  baja; fechas sin año, como las manda el host), y SSR, ticketing, teléfonos, nombres y emails como
  texto en `generalInfo` (`A4S`, `A7`, `A9`, `AN`, `APE`…). Sabre no publica la lista de valores de
  `action`. Autos, hoteles, tren, seguros y facturas no se tipan: quedan en la respuesta cruda
  (`onRawResponse`).
- **Asientos**: `seats` lista los `Item/Seats/Seat` de cada transacción (`[]` si no hay) con su
  `action` (vistos: `A4G`, `X4G` y `X4G*`), `status` (dos códigos pegados: `KKUN`, `NNSS`),
  `number`, `type` y el vuelo (`marketingAirline`, `flightNumber`, `bookingClass`, `origin`,
  `destination` y `departureDate`, `MM-DD`). En un cambio de horario dicen qué asientos se
  quitaron o se reasignaron. El SDK no interpreta `action` ni `status`: Sabre no publica qué
  significan (ni el `*`). El nombre del pasajero (`CustomerName`) no se tipa.
- **Un elemento sin `@Action`** no hace fallar la respuesta: el sample oficial manda
  `<GeneralInfo><Text>INVOICE</Text></GeneralInfo>`. Un `GeneralInfo`, `Remark`, `FlightSegment` o
  `Seat` sin ella se conserva con `action: ''`, y `warnings` trae un `SabreWarning` por tipo de
  elemento (`code: 'HISTORY_ENTRY_WITHOUT_ACTION'`) con la cuenta y los `rph`, nunca el texto.
- **Trae datos del pasajero** (nombres, teléfonos, emails). El SDK nunca los manda al log.
- **No registra las colocaciones en cola**, ni las del sistema ni un `place` manual (CERT): para eso están
  `queue.list`/`access` o los remarks `QUEUE_PLACE` de Get Booking.
- **Llámalo fuera de un recorrido de cola.** Dentro de una cola, Sabre rechaza el historial de otro
  PNR con `NAK6 -NOT ALLOWED- FINISH OR IGNORE OTHER ACTIVITY`, un `SabreBusinessError` (CERT). El
  PNR del AAA no cambia, `queue.state` sigue en `'inside'` y el recorrido sigue con `ignore`.
- Es una lectura: se reintenta. Un `locator` que no es de 6 caracteres alfanuméricos en mayúscula
  lanza un `TypeError` sin llamar a la red. Un PNR que no existe lanza un `SabreBusinessError`
  (`service: 'itineraryHistory'`).

### Buscar PNR por fecha de modificación

`session.reservation.searchByUpdateDate(request, options?)` (Search For Itineraries,
`Trip_SearchRQ` 4.5.0, vista `TripSearchTN`) devuelve los localizadores de los PNR del PCC que
cambiaron en una ventana de tiempo. La creación, un remark, la emisión y la cancelación cuentan
como cambio (CERT y producción). Sirve para sincronizar: después se relee cada localizador
(`booking.get`) para ver qué cambió.

```ts
const result = await legacy.withSession((session) =>
  session.reservation.searchByUpdateDate({
    pcc: 'ABCD',
    from: ultimoCorte,             // un instante: Date, o ISO 8601 con Z u offset
    to: new Date(),
    timeZone: 'America/Mexico_City', // la zona IANA del PCC: obligatoria
  }),
);
// result.status → 'complete' | 'truncated'
// result.reservations → [{ locator: 'ABCDEF' }, …] (sin repetidos)
// result.respondedAt → '2026-11-16T20:24:13Z'; result.warnings → []
```

- **Sabre lee la ventana en hora local**, sin zona. Tú pasas instantes y la `timeZone` del PCC, y
  el SDK los convierte con `Intl`. **`timeZone` no tiene default**: una zona equivocada corre la
  ventana varias horas sin error visible. Un string sin zona (`'2026-11-16T14:00:00'`) lanza
  `TypeError`. Todavía no está probado si la hora es la del PCC o la del host de Sabre (US
  Central): de marzo a noviembre difieren 1 h. Si la zona en que responde Sabre
  (`sabreLocalOffsetMinutes`) no coincide con `timeZone`, `warnings` trae `TIMEZONE_MISMATCH`.
- **Solapa las ventanas.** Empieza cada pasada al menos 1 h antes del corte anterior mientras la
  zona siga sin confirmar, y deduplica por localizador. No se sabe si `from` y `to` incluyen el
  borde, ni cuánto tarda un cambio en aparecer en producción (en CERT, menos de 2 minutos). El
  corte siguiente es `respondedAt` menos el solape, no `respondedAt` a secas.
- **`status: 'truncated'` no es un error.** Una búsqueda síncrona trae a lo sumo 800 PNR (500
  según el change log de Sabre), sin páginas. Si hay más, parte la ventana y vuelve a pedir.
- `anyBranch` es `true` por defecto: todos los PNR que el PCC puede ver. Con `false` solo salen
  los que creó ese PCC, y se pierden los creados en otro y emitidos ahí.
- Un PNR cancelado sigue saliendo con `searchType: 'ACTIVE'` (el default). `TripSearchTN` no trae
  `updatedAt`.
- Sabre corta la búsqueda a los 20 s. Si pasas un `signal` o un `timeoutInMs`, que sea de más.
- Es una lectura: nunca manda `ResultAction` (podría colocar los PNR en una cola), y se reintenta
  ante fallos de transporte, no ante errores de negocio. Un error de Sabre lanza
  `SabreTripSearchError`, un `SabreBusinessError` con `service: 'tripSearch'`, el `code` y la
  `severity` de Sabre, y un `reason`: `NO_PRIMARY_CRITERIA`, `CRITERIA_TOO_WEAK`,
  `TOO_MANY_RESULTS`, `SEARCH_TIMEOUT`, `PCC_NOT_ACCESSIBLE` (sin Branch Access a ese PCC) o
  `UNKNOWN`. Ninguno de estos errores se vio todavía en una respuesta real: la forma sale de la
  guía de Sabre.

### Confirmar un cambio de horario

`session.reservation.confirmAirSegments(request, options?)` (ADR-034) pasa a `HK` los segmentos
`TK` del PNR con `UpdateReservationRQ` 1.19.0 `CONFIRM-ALL`, con el End Transaction en la misma
llamada. Es una escritura.

```ts
const result = await legacy.withSession((session) =>
  session.reservation.confirmAirSegments({
    locator: 'ABCDEF',
    receivedFrom: 'SCHEDULE CHANGE',   // el recibido de la transacción: obligatorio
    expectedSegmentIds: ['8', '9'],    // los TK que esperas, por id de segmento de STL
  }),
);
// result.status → 'confirmed' | 'noop'
// result.segments → [{ id: '8', sequence: 1, marketingCarrier: 'B6', flightNumber: '3309',
//   from: 'JFK', to: 'FLL', departure: '2021-03-30T11:45:00', previousStatus: 'TK', status: 'HK' }, …]
// result.changed → ['8', '9']; result.warnings → []
// result.respondedAt → '2026-11-20T15:02:11Z' (el eb:Timestamp de Sabre, ISO 8601 UTC)
```

1. Relee el PNR (`GetReservationRQ`, `Stateful`).
2. Sin ningún `TK`, devuelve `status: 'noop'` y no escribe. Si los `TK` no son exactamente
   `expectedSegmentIds` (en cualquier orden), lanza `SabreReservationUpdateError` con
   `reason: 'SEGMENTS_CHANGED'`, `expectedSegments` y `actualSegments` (ids), y no escribe.
3. Manda `CONFIRM-ALL` y compara el PNR de la respuesta con el que leyó: `changed` trae los
   segmentos que cambiaron de estado, y `warnings` trae `NOT_APPLIED` si uno esperado no quedó
   en `HK`, y `UNEXPECTED_CHANGE` (con `segmentIds`) si `changed` trae un segmento que no
   esperabas (un `KK` que pasó a `HK`, por ejemplo).

- **`CONFIRM-ALL` confirma todos los `TK` del PNR**, no solo los que esperas: para eso está el
  paso 2. Sabre no permite confirmar un solo segmento por id.
- **Preguntas abiertas (Q-139, Q-140):** si `CONFIRM-ALL` toca también los `KK`, y cómo se
  relaciona el id de segmento de STL (`segments[].id`) con el `itemId` de `booking.get`. Los ids
  salen de `segments` o de una lectura STL.
- **El Update nunca se reintenta**: sale un solo `UpdateReservationRQ`, tampoco se reintenta
  `PREVIOUS ENTRY ACTIVE`, y un `retry.maxRetries` distinto de `0` lanza `TypeError`. La lectura
  previa sí se reintenta por defecto (`USG_*_BUSY`, fallos transitorios), y
  `retry: { maxRetries: 0 }` también la apaga.
- **Chequeos antes de la red:** un request mal formado (un `locator` que no son seis caracteres
  alfanuméricos en mayúscula, un `receivedFrom` vacío, una lista de ids vacía o un id vacío, y, solo
  en `removeAirSegments`, un `allowedStatuses` vacío: `confirmAirSegments` no tiene esa opción)
  lanza `TypeError` antes de cualquier llamada a Sabre. Los ids repetidos cuentan una vez.
- **`signal`:** un abort antes de mandar el Update relanza el `AbortError` tal cual; con el
  Update ya mandado, lanza `SabreUncertainOutcomeError` con `reason: 'ABORTED'`. El
  [timeout](#timeouts) del SDK durante el Update lanza el mismo error con `reason: 'TRANSPORT'`.
- `receivedFrom` va en el Update como `<ReceivedFrom><Name>…</Name></ReceivedFrom>`, igual que en
  el ejemplo de Sabre. Producción ya lo aceptó con un valor de 3 caracteres, y cuando la llamada
  cambia algo queda en el historial del PNR. Falta saber su largo máximo (Q-141).
- Un error de Sabre (`Errors/Error`, o `stl:ApplicationResults/Error`) manda `IgnoreTransaction`
  y lanza `SabreReservationUpdateError` (`service: 'updateReservation'`, `reason: 'SABRE_ERROR'`,
  con el `code`, el texto y la `severity` de Sabre): no se escribió nada. El mismo error en la
  lectura lanza igual, sin `IgnoreTransaction`.
- Lo que pudo haber llegado a Sabre sin una respuesta clara lanza `SabreUncertainOutcomeError`
  con `operation: 'reservation.confirmAirSegments'` y el localizador en `confirmationId`:
  `TRANSPORT` (fallo de red, o un corte al leer la respuesta), `GATEWAY_5XX` (cualquier SOAP
  fault, o un `5xx`), `UNPARSEABLE` (un body ilegible), `ABORTED` (un abort con el Update ya
  mandado), `END_TRANSACTION_PROBLEM` (`Success` junto con `Errors`), `PREVIOUS_ENTRY_ACTIVE` (Sabre agotó sus reintentos y una
  entrada del Update puede seguir en curso) o `PARTIALLY_APPLIED` (`Errors`, pero algún
  `UpdateResult` dice `SUCCESS`). No se manda `IgnoreTransaction`. **Cierra la sesión
  y relee el PNR en una nueva antes de reintentar**: el cambio incierto puede seguir pendiente en
  el área de trabajo de la sesión, y un End Transaction posterior en la misma sesión podría
  commitearlo.
- `USG_*_BUSY` y un error de sesión salen tal cual: Sabre no procesó el Update.
- `onRawRequest` y `onRawResponse` se llaman una vez por cada llamada a Sabre: la lectura, el
  Update y, si hace falta, el `IgnoreTransaction`.

#### Quitar los segmentos viejos

`session.reservation.removeAirSegments(request, options?)` (ADR-034) borra los segmentos aéreos
que elijas (casi siempre los vuelos viejos `UN`/`HX` de un cambio de horario) con un
`ProductUpdate op="D"` por segmento, todos en un solo `UpdateReservationRQ` con el End
Transaction. Es una escritura.

```ts
const result = await legacy.withSession((session) =>
  session.reservation.removeAirSegments({
    locator: 'ABCDEF',
    receivedFrom: 'SCHEDULE CHANGE',   // obligatorio
    segmentIds: ['8', '10'],           // ids de segmento de STL, uno o más
    // allowedStatuses: ['UN', 'HX'],  // el default; HK nunca está
  }),
);
// result.status → 'removed'
// result.segments → los segmentos aéreos que quedan en el PNR, con previousStatus
// result.changed → ['8', '10']; result.warnings → []
```

1. Relee el PNR (`GetReservationRQ`, `Stateful`).
2. Revisa cada segmento de `segmentIds` y lanza `SabreReservationUpdateError`, sin escribir nada
   (tampoco los demás segmentos), con el primer `reason` que aplique: `'SEGMENT_NOT_FOUND'` (no
   está en el PNR), `'SEGMENT_ID_MISMATCH'` (su `Product@id`, que es lo que borra `op="D"`, falta
   o no es igual a su id) o `'SEGMENT_STATUS_NOT_ALLOWED'` (su estado no está en
   `allowedStatuses`). `actualSegments` trae los ids que no pasaron.
3. Manda las bajas y compara el PNR de la respuesta con el que leyó: `changed` trae los segmentos
   que ya no están (o cambiaron de estado). `warnings` trae `NOT_APPLIED` si un segmento pedido
   sigue en el PNR o su `UpdateResult` no es `SUCCESS`, y `UNEXPECTED_CHANGE` (con `segmentIds`)
   si `changed` trae un segmento que no pediste (un segmento casado que la aerolínea canceló con
   el pedido, por ejemplo). `NOT_APPLIED` puede nombrar un segmento que también está en
   `changed`: pasa cuando su `UpdateResult` no es `SUCCESS` pero el PNR ya no lo tiene, así que
   las dos respuestas de Sabre se contradicen; relee el PNR antes de fiarte de cualquiera.

- **`allowedStatuses` vale `['UN', 'HX']` por defecto** (`DEFAULT_REMOVABLE_STATUSES`): un `HK`
  nunca se borra con el default. Si pasas la lista, reemplaza el default (no se suma a él), y los
  estados se pasan a mayúsculas y sin repetidos; una lista vacía lanza `TypeError`.
- **Al borrar segmentos `UN` también se fueron SSR `TKNE` y `TicketingRequest`:** es lo observado
  en producción. Junto con los segmentos, el PNR perdió los SSR `TKNE` ligados a ellos y sus
  `TicketingRequest`. `changed` y `warnings` no lo dicen: solo comparan segmentos aéreos.
- **Probado en producción con `UN`; con `HX`, sin probar (Q-140):** el ejemplo de Sabre de
  `op="D"` borra un `HK`, y que borre igual un `HX` es un supuesto. El chequeo de `Product@id` del
  paso 2 evita que una diferencia entre los dos ids borre otro segmento.
- **Bajas parciales:** si Sabre responde `Errors` pero muestra que alguna baja se aplicó (un
  `UpdateResult` con `SUCCESS`, o un segmento pedido que falta en un `Reservation` que sí trae
  segmentos aéreos), lanza
  `SabreUncertainOutcomeError` con `reason: 'PARTIALLY_APPLIED'` y no manda `IgnoreTransaction`.
  Sin esa evidencia, es un `SABRE_ERROR` como arriba.
- Los errores, los inciertos (`operation: 'reservation.removeAirSegments'`), los reintentos y los
  callbacks crudos funcionan igual que en `confirmAirSegments`: el Update sale una sola vez,
  también con `PREVIOUS ENTRY ACTIVE`, y después de un incierto cierras la sesión y relees el PNR
  en una nueva.

#### Releer antes de reintentar

Tras un `SabreUncertainOutcomeError` de `confirmAirSegments` o `removeAirSegments` no sabes si el
cambio se guardó. `legacy.withSession` ya cierra la sesión cuando el callback lanza, así que no la
reutilices: **relee el PNR en una sesión nueva** antes que cualquier otra cosa.

```ts
try {
  await legacy.withSession((session) => session.reservation.confirmAirSegments(request));
} catch (error) {
  if (!(error instanceof SabreUncertainOutcomeError)) throw error;
  // error.operation → 'reservation.confirmAirSegments'; error.confirmationId → 'ABCDEF'; error.reason
  const again = await legacy.withSession((session) => session.reservation.confirmAirSegments(request));
  // again.status → 'noop' si el cambio se guardó, 'confirmed' si no
}
```

- **Volver a llamar al mismo método en una sesión nueva es seguro**, porque lee primero y
  comprueba en local. `confirmAirSegments` responde `status: 'noop'` cuando el PNR ya no tiene
  segmentos `TK` (el cambio se guardó) y solo vuelve a escribir si siguen ahí con los ids que
  esperas. `removeAirSegments` lanza `SEGMENT_NOT_FOUND`, sin escribir, cuando los segmentos ya no
  están, y borra los que quedaron tras un `PARTIALLY_APPLIED`.
- Para mirar sin escribir, lee el PNR con `sabre.booking.get` (`flights[].flightStatusCode` trae
  el estado de cada segmento). Cómo se relaciona su `itemId` con el id de segmento de STL es la
  Q-140: no los compares hasta que se confirme.

### Ventas del día

`session.reporting.dailySalesSummary(request?, options?)` lee las ventas del día (el «Summary» del
DQB, `TKT_TravelAgencyReportsRQ` / `DailySalesSummaryRQ` 1.2.2): una transacción por movimiento del
PCC en ese día (ventas, reembolsos, voids, EMD y MCO), sin tope, y los totales del día.

```ts
const report = await legacy.withSession((session) =>
  session.reporting.dailySalesSummary({ date: '2026-11-12' }),
);
// report.status → 'complete' | 'incomplete' | 'deferred'
// report.transactions[0] → { documentType: 'TKT', transactionCode: 'SALE', documentNumber,
//                            documentStatusCode, pnrLocator, passengerName, payments,
//                            transactionDateTime: '2026-11-12T11:02:00.000', … }
// report.totals → por tipo de transacción, settlement y moneda
```

- **Un día por llamada**, sin rango. Sin `date`, es el día en curso, hasta minutos antes de la
  llamada (producción). Los filtros son `pcc`, `documentType`, `settlementType`, `airline` y
  `documentNumber`.
- **Las fechas y horas llegan tal como las manda Sabre, sin zona**: `transactionDateTime` es
  `'YYYY-MM-DDTHH:MM:SS.sss'`, en hora local del PCC en producción. El SDK no las convierte,
  porque no conoce la zona.
- **Solo `status: 'complete'` es el día entero.** `incomplete` quiere decir que Sabre no pudo leer
  algunos documentos (`failedDocuments`), así que faltan transacciones. `deferred` quiere decir
  que Sabre dejó el reporte en caché (`deferred.reportId`) o sigue corriendo: vuelve a pedirlo más
  tarde. El SDK no manda `CachedReportRQ`.
- Un void no agrega una transacción: la venta original sigue como `SALE` con
  `documentStatusCode: 'V'`, y no cuenta en `totals` (CERT).
- Los importes van como string, tal como los manda Sabre. **Trae nombres de pasajeros**
  (`passengerName`); el SDK nunca los registra en el log.
- Otro PCC necesita Branch Access. Sin él, Sabre responde `45100` y el SDK lanza
  `SabreBusinessError` (`service: 'dailySalesSummary'`). Un filtro con forma equivocada lanza
  `TypeError` sin llamar a la red.
- **En CERT el reporte puede no tener datos**: un PCC que no emite recibe un reporte `complete`
  sin transacciones. Un reporte vacío en CERT no prueba nada.
- Es una lectura: se reintenta ante fallos de transporte, no ante errores de negocio.

### Colas

Las operaciones de cola están en `session.queue`. `pcc` es opcional en cada llamada, y por defecto
es el de la sesión. Una cola (`QueueRef`) tiene tres formas:

| Cola | `QueueRef` | Viaja como |
| - | - | - |
| Numérica, de 0 a 511 | `400` | `Number="400"` |
| Alfabética, una o dos letras mayúsculas | `'S'` | `Number="S"` |
| Con nombre (tablas QN y QNB) | `{ name: 'HOTELS' }` | `Name="HOTELS"` |

Las colas que devuelve `count` se pasan tal cual a las demás operaciones. `'S'` es la **cola de
mensajes** del PCC: tiene mensajes y no PNR, y Sabre no la lista, así que `list({ queue: 'S' })`
lanza un `TypeError` sin llamar a Sabre. Se recorre a mano: `access({ queue: 'S' })` devuelve el
primer mensaje (`kind: 'message'`) e `ignore()` el siguiente, sin sacarlo de la cola. `process` y
`place` dentro de la `S` lanzan un `TypeError` sin llamar a Sabre. `remove()` manda `QR`, pero
todavía no hay evidencia de qué hace Sabre con el mensaje. Para distinguirla, `isMessageQueue(queue)`
devuelve `true` solo con `'S'`, y `MESSAGE_QUEUE` es `'S'`:

```ts
import { isMessageQueue } from 'sabre-client';

const { queues } = await session.queue.count();
const pnrQueues = queues.filter(({ queue }) => !isMessageQueue(queue));
```

> **Migración desde la 0.4.x**: `count` devolvía la cola `S` como `{ name: 'S' }`, que Sabre
> rechaza (`INVALID QUEUE NAME FORMAT`). Ahora devuelve `'S'`. Un código como
> `typeof q === 'number' ? … : q.name` deja de compilar, porque `q` puede ser un `string`. Un
> `{ name }` de una o dos letras mayúsculas ahora lanza un `TypeError` que pide pasar la letra, y
> `'12'` o `'s'` también lanzan: cada cola tiene una sola forma.

| Método | Servicio de Sabre | Devuelve |
| - | - | - |
| `count({ pcc?, queue?, range?, selection? })` | `QueueCountLLSRQ` | `{ queues: [{ queue, count }], totals, countedAt, additionalInfo?, warnings }` |
| `activity({ pcc?, queue?, range? })` | `QueueAnalysisLLSRQ` | `{ queues: [{ queue, numMessages, ended, ignored, … }], totals, analyzedAt, warnings }` |
| `list({ queue, pcc?, primaryPassenger?, selection? })` | `QueueAccessLLSRQ` (`List`) | `{ locators, entries, paragraph, warnings }`, sin entrar a la cola |
| `access({ queue, pcc?, selection? })` | `QueueAccessLLSRQ` | `QueueStep` |
| `ignore()` | `QueueAccessLLSRQ` (`I`) | `QueueStep` |
| `remove({ from? })` | `QueueAccessLLSRQ` (`QR`) | `QueueStep` |
| `place({ to, locators? })` | `QueuePlaceLLSRQ` | `QueueStep` dentro de una cola, `{ placements, text, warnings }` fuera |
| `exit()` | `QueueAccessLLSRQ` (`QXI`) | `void` |

```ts
type QueueStep =
  | { done: false; kind: 'pnr'; item: QueueItem; warnings: SabreWarning[] }
  | { done: false; kind: 'message'; message: { text: string[] }; warnings: SabreWarning[] } // cola 'S'
  | { done: true; reason: 'end-of-display' | 'empty'; message: string; warnings: SabreWarning[] };
```

> **Migración desde la 0.4.x**: un paso que no terminó ahora trae `kind`. Comprueba
> `step.kind === 'pnr'` antes de leer `step.item`. Solo la cola `S` devuelve `kind: 'message'`.

- **`list` devuelve la cola entera en una respuesta**: no pagina, ni con más de 1000 PNR (1221 en
  unos 279 KB, en producción). `selection` la acota, pero en la lista Sabre solo acepta `QD`
  (fecha de colocación en la cola, p. ej. `{ function: 'QD', criteria: '05NOV' }`) o `AK` (el
  agente que lo colocó, PCC más firma, p. ej. `'PCC1AAT'`; todavía no se probó en la lista). Otro
  código lanza `TypeError` sin llamar a Sabre. El `placedAt` de una entrada de la lista es cuándo
  se colocó el PNR en la cola, la fecha por la que filtra `QD`.
- **Filtros de `count`**: `queue` cuenta una sola cola, y `range: { start, end }`, un rango de
  colas numéricas; no se combinan. Con `range`, Sabre devuelve cada cola del rango, **también las
  vacías**, con `count: 0` (sin filtros las omite), y `totals` (`{ messages, specials, pnrs }`)
  son los del rango, no los de todo el PCC. `selection` admite hasta 8 filtros, como
  `access`, y cuenta solo los PNR que cumplen: el host acepta cualquier código (`QD`, `AK`, `AL`,
  `PI`, `AC`… y combinaciones), y con el mismo `QD` la cuenta coincide con `list`. Necesita
  `queue`: sin cola, Sabre responde `QUEUE SELECTED NOT VALID OR CLOSED`, y con un rango,
  `KEYS NOT ALLOWED`, así que el SDK lanza `TypeError` antes. Con `selection`, `totals.unfiltered`
  es cuántos PNR tiene la cola sin filtrar (el `1 MATCHING PNRS OUT OF 80` del host); con `queue`
  sola, Sabre no manda `totals`. `additionalInfo` lee `AdditionalQueueInfo` (una cola transferida a
  otra), tipado desde el design: ninguna respuesta real lo trajo todavía.

  ```ts
  const { queues, totals } = await session.queue.count({ queue: 20, selection: [{ function: 'QD', criteria: '08NOV' }] });
  // queues: [{ queue: 20, count: 1 }], totals: { unfiltered: 80 }
  ```
- **`activity`** devuelve, por cola, los ocho contadores de la pantalla `QA` del host:
  `numMessages` (los que están hoy en la cola), `ended`, `ignored`, `moved`, `removed`,
  `transferred`, `leftMessageToContact` y `unableToReach`, más `totals` para el PCC. Sabre lista
  también colas vacías con contadores. Ninguna fuente dice desde cuándo cuentan, así que el SDK los
  devuelve tal cual. Como `count`, es una lectura: se reintenta, funciona dentro o fuera de una
  cola y no pide duty code 9. Acepta los mismos `queue` o `range` que `count` (no los dos): con
  `queue`, solo esa cola y sin `totals`; con `range`, cada cola del rango, también las que tienen
  todos los contadores en 0, y los `totals` del rango.
- **Cada resultado de colas trae `respondedAt`**: el `eb:Timestamp` de Sabre, en ISO 8601 UTC
  (`'2026-11-06T17:34:16Z'`). A diferencia de `countedAt` y `placedAt`, que llegan como los manda
  el host (sin año y en hora local del PCC), trae año y zona. Solo falta si Sabre no lo manda.

- **El fin de cola es un resultado, no un error.** `END OF DISPLAY FOR REQUESTED DATA` da
  `{ done: true, reason: 'end-of-display' }`, y una cola vacía (`QUEUE SELECTED WAS EMPTY`) da
  `reason: 'empty'`. En los dos casos la sesión queda fuera de la cola. Cualquier otro error de
  Sabre se lanza como `SabreBusinessError`.
- **Las operaciones que avanzan devuelven el ítem siguiente**, así que no hace falta una llamada
  extra por PNR. Dentro de una cola, `place` mueve el PNR actual a las colas de destino y devuelve
  el siguiente.
- **El SDK lleva la cuenta de si la sesión está dentro de una cola** (`session.queue.state`:
  `'outside'`, `'inside'` o `'unknown'`). Fuera de una cola, `ignore`, `remove` y `exit` lanzan un
  `TypeError` sin llamar a la red. Lo mismo pasa con `access` estando dentro de una cola, y con
  `place` con `locators` dentro de una cola o en `'unknown'`. Si una operación falla
  dentro de una cola con un error que no es de sesión, el estado pasa a `'unknown'`, porque el SDK
  no sabe si Sabre dejó la sesión adentro. Para salir, llama a `exit()`: con `'unknown'`, tolera
  `CANNOT DO THIS IF OFF QUEUE`.
- **`place`**: dentro de una cola coloca el PNR actual. Con `locators` (hasta 6), coloca esos PNR
  desde fuera de una cola. Sin ninguno de los dos, coloca el PNR del AAA.
- **`instructionCode` (el PIC) es obligatorio en cada destino de `place`.** Tiene que estar en
  0–191 o 200–254. Producción rechaza un `place` sin PIC, aunque el design lo dé como opcional.
- **`QueueItem`** trae `locator`, el `placedAt` y el `placedBy` de `Line`, `primaryPassenger` y
  `group` cuando Sabre los manda, y `paragraph`: el PNR en formato de host, línea por línea y
  sin tocar. `placedAt` es el texto que llegó, con o sin año. Dentro de una cola es la
  creación del PNR, no su colocación en la cola: esa es el `placedAt` de `list`, y son fechas
  distintas. `resolveHostDate` lo convierte en una
  fecha completa.
- `count` dentro de una cola no cuenta el PNR que está en pantalla.

### Recorrer una cola con `process`

`process` entra a la cola, llama a tu callback por cada PNR, ejecuta la acción que devuelve y
termina en el fin de cola. No hace nada que no se pueda hacer con las primitivas: cubre el caso
común y se asegura de que la sesión salga de la cola.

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

- Al llegar a `limit`, sale de la cola con `QXI`. `limit` es opcional y no tiene tope por defecto,
  pero conviene pasarlo.
- Si el callback lanza, `process` sale de la cola con `QXI` y propaga el error. No lo convierte en
  `ignore`. Para seguir de largo, atrapa el error en el callback y devuelve `ignore`.

### Leer el párrafo

`parseQueueParagraph(item.paragraph, { referenceDate })` es una función pura aparte, que no corre
sola. Devuelve `{ messages, passengers, segments, ticketing, receivedFrom, unparsed }`: los avisos
de cola (`011  SEE REMARKS` → `{ instructionCode: 11, text: 'SEE REMARKS' }`), los nombres, los
segmentos con su estado, el campo de ticketing con una marca `issued` y la línea de recibido.

- **Es best effort.** El formato de host no tiene contrato. Una línea que el parser no reconoce va
  a `unparsed`, y el parser no lanza.
- **`referenceDate` es obligatorio.** Las fechas del host vienen sin año (`06SEP`), así que el año
  se resuelve contra esa fecha. Los segmentos y el ticketing toman la fecha más cercana dentro de
  ±6 meses, y la línea de recibido se resuelve hacia atrás. Las fechas salen como strings ISO sin
  zona horaria.
- No lee los plazos que las aerolíneas escriben como texto libre en remarks, SSR u OSI. Su formato
  lo pone cada aerolínea. El texto sigue en `paragraph`.

### Leer un remark `QUEUE_PLACE`

Get Booking devuelve dónde se colocó el PNR como un remark con `type: 'QUEUE_PLACE'`. Su `text`
junta el PCC, la fecha, la cola y el PIC sin separadores. `parseQueuePlaceRemark(text)` lo separa:

```ts
parseQueuePlaceRemark('Q1W25SEP146/015'); // { pcc: 'Q1W', date: '25SEP', queue: 146, pic: 15 }
```

Devuelve `null` si el texto no tiene esa forma, o si el día, el mes, la cola (0–511) o el PIC
(0–191, 200–254) están fuera de rango. `date` viene sin año: se resuelve con
`resolveHostDate(date, referenceDate)`. Leer los remarks de la reserva le toca al consumidor.

### Probar tu lógica de colas: `sabre-client/testing`

`sabre-client/testing` es una entrada aparte, con un fake de las sesiones y las colas de Sabre. No
forma parte del bundle principal. `createQueueFake` devuelve un `fetch` que pasas en
`config.fetch`, así que tu test pasa por el transporte, la sesión y el parseo reales del SDK, sin
red:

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
fake.openSessions; // 0: la sesión se cerró
```

- Cada PNR es un párrafo, con el localizador tomado de su línea de firma, o
  `{ locator, paragraph?, placedAt?, placedBy?, primaryPassenger? }`. A un párrafo sin línea de
  firma se le agrega una sintética. `pnrs` agrega PNR que no están en ninguna cola, para
  `place({ locators })`. El fake no tiene AAA: fuera de una cola, `place` necesita `locators`.
- `queues['S']` es la cola de mensajes: cada elemento es el texto de un mensaje (`string[]`), no
  un PNR. `access` lo muestra sin `Line`, como Sabre, y `fake.messages()` da los que quedan. Que
  `remove` saque el mensaje es un supuesto del fake, no se probó con Sabre.
- `queue.activity`: `numMessages` sale de las colas del fake (sin el PNR en pantalla, como en
  `count`, igual que CERT). Los otros siete contadores valen 0, salvo que los siembres con
  `activity: { '9': { ignored: 27 } }`. Las acciones del fake **no** los cambian: nadie probó qué
  contador sube Sabre con cada acción.
- `reservation.history`: `histories: { AAAAAA: [transacciones] }` fija lo que devuelve cada PNR,
  con la forma de `ReservationHistoryTransaction` (las listas que falten llegan vacías, `seats`
  incluida; un `action: ''` sale sin `Action`). Un PNR que
  el fake conoce sin historial sembrado devuelve una transacción sintética (su creación), y un
  localizador desconocido da un error de host marcado como no simulado. Dentro de una cola, el
  historial de otro PNR se rechaza con `NAK6 -NOT ALLOWED- FINISH OR IGNORE OTHER ACTIVITY` y el del
  PNR en pantalla se devuelve, como en CERT.
- Responde como producción: colas vacías, el fin de cola, `place` que mueve el PNR, el PIC
  obligatorio y una sesión vencida con `fake.expireSessions()`. `fake.calls` lista lo que pidió el
  SDK.
- `queue.count` y `queue.activity` con `queue` o `range` responden como producción: una cola sin
  `totals`, o cada cola del rango, también las vacías.
- `selection` se simula para `QD`, `AK`, `AL`, `PI` y `AC` (`QUEUE_FAKE_SELECTION_FUNCTIONS`), en
  `access`, `list` y `count`, combinados con Y:
  - `QD` filtra por `placedAt` (`'05NOV'` o `'5NOV'`);
  - `AK` filtra por `placedBy`, PCC más firma (`'ABCDAAT'`);
  - `AL` filtra por la aerolínea de los segmentos aéreos del párrafo, y `AC` por su estado (una
    letra cubre todos los estados que empiezan con ella);
  - `PI` filtra por el PIC con que lo colocó `place` o, si no, por el aviso de PIC del párrafo
    (`011  SEE REMARKS`).

  `access` recorre solo los PNR que cumplen y termina en `END OF DISPLAY`, también al entrar si
  ninguno cumple (un supuesto del fake), e `ignore`, `remove` y `place` saltan los demás. `list`
  devuelve solo las `Line` que cumplen y, como Sabre, rechaza un código que no sea `QD` ni `AK`.
  `count` con `queue` cuenta los que cumplen y devuelve `totals.unfiltered`; con `range` o sin
  cola, da los errores de Sabre. Otro código recibe un error de host marcado como no simulado,
  nunca la cola entera.
- `reporting.dailySalesSummary`: `dailySales` siembra las transacciones por PCC y fecha
  (`{ ABCD: { '2026-11-12': [transacciones] } }`, con la forma de `DailySalesTransaction`), o un
  día con `status: 'incomplete'` o `'deferred'`, o un `errorCode` como `'45100'`. Sin `pcc` usa el
  PCC de la sesión; sin `date`, el día de `now()` en `dailySalesTimeZone` (una zona IANA, `'UTC'`
  por defecto). Un PCC o un día sin sembrar da un reporte `complete` vacío. El filtro
  `documentType` se simula, los demás no, y los `totals` salen vacíos.
- `reservation.searchByUpdateDate`: `tripSearch.reservations` siembra los PNR, cada uno con su
  `locator`, el PCC que lo creó (`createdBy`), los otros PCC que lo pueden ver (`visibleTo`), los
  instantes en que cambió (`updatedAt`, uno o varios) y `pastDate`. Necesita
  `tripSearchTimeZone`, la zona IANA en que Sabre lee `After`/`Before` y escribe el
  `TimeStamp` de la raíz (sin default, como el `timeZone` del request). Un consumidor que pase
  otra zona ve la ventana corrida y `TIMEZONE_MISMATCH`, como con Sabre. `anyBranch: false` trae
  solo los PNR que creó ese PCC, y `searchType` sigue a `pastDate`. Los dos bordes de la ventana
  entran (un supuesto del fake). `tripSearch.limit` (800 por defecto) trunca, con
  `TotalResults` y `200006`. `tripSearch.errors` fuerza errores en orden, uno por búsqueda, por
  `reason`. **No simula** el retraso entre un cambio y su aparición.
- **No simula** los PCC en las colas (son las mismas para cualquier `pcc`) ni las reglas de
  combinación de `selection` del host.
- `queueFixtures` trae las respuestas anonimizadas que se grabaron en producción (`walk`,
  `emptyQueue`, `place`…), como `{ operation, status, body }`. Cada una tiene sus propios alias de
  localizador (`walk`: `AAAAAA`–`AAAAAD`, `place`: `AAAAAE`–`AAAAAF`,
  `placeWithoutInstructionCodeInside`: `AAAAAG`–`AAAAAH`), y sus líneas de firma conservan la
  forma (`… <alias> H`).
- `queueFakePnrs(fixture)` convierte una grabación en los PNR del fake: primero los de `list`, en
  orden, con su `Line`, y el párrafo que mostró `access`, `ignore`, `remove` o `place` para cada
  uno. La cola la eliges tú, y puedes juntar fixtures. Los PNR de `queueFixtures` no traen
  `primaryPassenger`: el `list` se grabó sin `primaryPassenger: true` (`/LN`), así que Sabre no
  mandó el nombre. Si necesitas uno, agrégalo con un `map`:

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

#### Cambios de itinerario (`confirmAirSegments` y `removeAirSegments`)

`reservationUpdate` siembra los PNR con sus segmentos aéreos (`id`, `status` y, si quieres,
`sequence`, aerolínea, vuelo, origen, destino y horas locales). `productId` es el `Product@id`
que borra `op="D"`: por defecto, igual a `id`; uno distinto, o `null` para omitirlo, fuerza
`SEGMENT_ID_MISMATCH`. El fake responde
`GetReservationRQ`, `UpdateReservationRQ` (`CONFIRM-ALL` y `ProductUpdate op="D"`) e
`IgnoreTransactionLLSRQ`, y guarda el estado de cada PNR: `confirmAirSegments` y
`removeAirSegments` releen lo que dejó la escritura anterior, así que `noop`, `SEGMENTS_CHANGED`,
`SEGMENT_NOT_FOUND` y `SEGMENT_STATUS_NOT_ALLOWED` salen igual que con Sabre.

```ts
const fake = createQueueFake({
  reservationUpdate: {
    reservations: [{ locator: 'ABCDEF', segments: [{ id: '8', status: 'TK' }, { id: '9', status: 'UN' }] }],
    outcomes: [{ uncertain: 'TRANSPORT', applied: true }],
  },
});

await session.reservation.confirmAirSegments(request); // SabreUncertainOutcomeError, reason TRANSPORT
fake.airSegments('ABCDEF'); // [{ id: '8', status: 'HK', … }, { id: '9', status: 'UN', … }]
await otherSession.reservation.confirmAirSegments(request); // noop: el cambio ya estaba guardado
```

- Un localizador no sembrado da `700226` en la lectura.
- `reservationUpdate.outcomes` fuerza el desenlace de cada `UpdateReservationRQ`, en orden. Un
  `noop` o un `SEGMENTS_CHANGED` no mandan Update, así que no consumen ninguno:
  - `'applied'` (sin forzar): los `TK` pasan a `HK`, o los segmentos pedidos salen del PNR y los
    demás se renumeran;
  - `'notApplied'`: `Success` sin cambios, y el SDK avisa `NOT_APPLIED`. Con
    `{ notApplied: { status: 'FAILED' } }`, el `UpdateResult@Status` de cada baja es ese;
  - `{ sideEffects: { '9': null } }`: escribe lo pedido y además borra (`null`) o cambia de
    status (`'UC'`) un segmento que nadie pidió, para probar `UNEXPECTED_CHANGE`;
  - `{ error: { code, message?, severity? } }`: un error de Sabre sin escribir, seguido del
    `IgnoreTransaction` del SDK. `700432`, `700411`, `700408` y `500810` llevan el texto de las
    fuentes. Con `removed: ['8']` (bajas pedidas en ese Update), es una baja parcial: esas sí se
    guardan y la respuesta trae su evidencia, para probar `PARTIALLY_APPLIED`;
  - `{ uncertain, applied? }`, con `TRANSPORT`, `GATEWAY_5XX`, `UNPARSEABLE`, `ABORTED` (un
    `AbortError` aunque la llamada no traiga `signal`), `END_TRANSACTION_PROBLEM` y
    `PREVIOUS_ENTRY_ACTIVE`. `applied` dice si el cambio quedó guardado, para probar la
    relectura; por defecto, sí solo con `END_TRANSACTION_PROBLEM`.
- `fake.calls` registra `getReservation`, `updateReservation` (con el localizador y el
  `receivedFrom`) e `ignoreTransaction`. `fake.airSegments(locator)` devuelve el estado actual.
- **No se simula** el AAA: un Update sin lectura previa en la sesión recibe un fault marcado como
  no simulado, y `700408` solo sale si se fuerza.

#### Búsqueda, reservas y emisión (REST)

El mismo `fake.fetch` responde también al cliente REST (`Sabre`): el token, Bargain Finder Max,
Revalidate Itinerary, Get Seats, Create, Get y Cancel Booking, y Fulfill y Void Flight Tickets. Pásalo
en la config de `Sabre` para correr todo el flujo, de la búsqueda al void, sin red:

```ts
import { Sabre } from 'sabre-client';
import { createQueueFake } from 'sabre-client/testing';

const fake = createQueueFake({
  bookings: { ABCDEF: {} }, // o deja que booking.create cree FAKEAA, FAKEAB…
  ticketing: { fulfill: [{ downline: 'COMMISSION_REQUIRED' }, 'issued'] },
});
const sabre = new Sabre({ ...config, fetch: fake.fetch });

await sabre.tickets.fulfill(request); // SabreUncertainOutcomeError, reason DOWNLINE_SERVICE_ERROR
await sabre.tickets.fulfill(request); // issued: un boleto TE, que aparece en booking.get
await sabre.booking.cancel({ confirmationId: 'ABCDEF', cancelAll: true, flightTicketOperation: 'VOID' });
await sabre.tickets.verify({ confirmationId: 'ABCDEF' }); // notFound: el boleto ya está en TV

// Elige el siguiente desenlace en el mismo fake, sin volver a crearlo:
fake.ticketing.next({ fulfill: { uncertain: 'TRANSPORT', issued: true } });
```

- `air.bargainFinderMax` devuelve hasta tres itinerarios ficticios para los aeropuertos, las fechas y
  los pasajeros pedidos, siempre los mismos: dos directos (`XX101` a las 08:00 por 100 USD y `XX102`
  a las 14:00 por 110 USD) y una conexión en `ZZZ` (`XX201` y `XX202`, 210 USD), que no sale con
  `MaxStopsQuantity: 0`. Cada tramo siguiente suma 10 a los números de vuelo (`XX111`…) y su precio.
  Los precios son por pasajero, iguales para todos los tipos, con 10 % de impuestos. No tiene en
  cuenta la hora pedida ni las demás preferencias, como aerolíneas y cabina.
- `air.revalidateItinerary` devuelve los vuelos del request con la misma regla de precio, así que un
  itinerario del fake conserva el suyo. Acepta cualquier vuelo y nunca dice que uno se agotó.
- `air.getSeats` devuelve el mismo mapa pequeño para todos los vuelos: `10A` y `10C` cuestan 35.00,
  `10B` está ocupado, `11C` es solo de consulta, y `11A`, `11B` y la fila 12 están libres. Por
  `pnrLocator` necesita una reserva creada con `booking.create`; un localizador desconocido da el
  `502` visto en CERT.
- `booking.get` devuelve los vuelos y asientos que recibió `booking.create`, y el boleto cuesta lo
  que dijo la búsqueda por pasajero. Con vuelos que no son de la búsqueda del fake, el boleto cuesta
  100.00.
- Después de reservar, el fake maneja **un solo pasajero y un solo boleto**, sin importar cuántos
  pidió la búsqueda: `booking.get` devuelve un viajero, `air.getSeats` por `pnrLocator` un adulto, y
  `tickets.fulfill` un boleto con el precio por pasajero. Con varios pasajeros, los boletos no suman
  el `totalPrice` de la búsqueda.
- Una búsqueda, revalidación o petición de asientos que el fake no puede leer recibe un `400`
  `NOT_SIMULATED` que lo explica (`SabreGatewayError`).

- `tickets.fulfill` emite un boleto `TE` por reserva, que después aparece en `booking.get` y en
  `tickets.verify`. Una segunda emisión sobre una reserva con un boleto vigente da
  `BOOKING_FULFILLED`.
- `booking.cancel` con `VOID` deja los boletos vigentes en `TV`, devuelve sus números en
  `voidedTickets` y, con `cancelAll`, cancela la reserva en la misma llamada. `isTicketed` sigue en
  `true`, como en CERT. `VOID` sobre una reserva sin boletos da `NO_ITEMS_CANCELLED` con
  `UNABLE_TO_VOID_TICKET` y no cancela nada.
- `tickets.void` deja en `TV` los boletos pedidos (o todos los vigentes, por `confirmationId`) y la
  reserva sigue viva. Si hay un boleto que no se puede anular, `HALT_ON_ERROR` no anula nada y
  `ALLOW_PARTIAL_CANCEL` anula los demás. Que `HALT_ON_ERROR` no anule nada es una suposición, no
  algo visto en CERT: Sabre pudo anular los boletos anteriores. Prueba ese caso con
  `PARTIALLY_APPLIED`.
- `ticketing.fulfill` y `ticketing.void` fuerzan los desenlaces siguientes, en orden:
  - `'issued'` o `'partial'` (`PARTIAL_FULFILLMENT`);
  - `{ uncertain: reason, issued? }`, para cada reason de `SabreUncertainOutcomeError`. `issued`
    dice si la reserva quedó emitida de verdad, para probar tu verificación. Con `NOT_COMMITTED`
    el boleto existe pero Get Booking no lo muestra (un *ghost ticket*);
  - `{ downline }`, para los cuatro `DOWNLINE_SERVICE_ERROR` vistos en CERT, con su texto real:
    `INVALID_TICKET_STOCK`, `COMMISSION_REQUIRED`, `HARDCOPY_PRINTER` y `SECURE_FLIGHT`;
  - `{ error, description? }`, para cualquier otro error de Fulfill, como `PRICE_MISMATCH`;
  - para el void, `'voided'`, `{ uncertain, voided? }` o `{ uncertain: 'PARTIALLY_APPLIED' }`, que
    anula el primer boleto vigente (en `tickets.void` por `tickets`, el primero del request),
    conserva la reserva y responde con un error. `tickets.void` y `booking.cancel` con `VOID`
    comparten esta lista: cada llamada toma el primer desenlace que quede, sea cual sea.
    `PARTIALLY_APPLIED` necesita dos o más boletos que anular (siémbralos en `bookings`) y no va con
    `ALLOW_PARTIAL_CANCEL`, donde ese error sería un aviso: si no se cumple, el fake responde un
    `400` `NOT_SIMULATED` que lo explica (`SabreGatewayError`), no anula nada y deja el
    desenlace en la lista. `UNPARSEABLE` responde HTML. Un `200` vacío (`{}`), uno solo con
    avisos o un error como `SYSTEM_SLOW_DOWN` no se pueden forzar, pero dan la misma clase y la
    misma `reason`.
- `fake.ticketing.next({ fulfill, void })` recibe uno de esos desenlaces, o una lista, y lo pone
  delante de los que sigan pendientes. Uno inválido lanza un `TypeError` y no cambia nada.
- `fake.calls` registra `token`, `bargainFinderMax`, `revalidateItinerary`, `getSeats`,
  `createBooking`, `getBooking`, `cancelBooking`, `fulfill` y `voidTickets`, con el localizador
  cuando la llamada lo tiene.
- **No se simula**: horarios, tarifas ni disponibilidad reales (los datos de la búsqueda son una
  suposición con la forma que lee el SDK, no una copia de Sabre), las tarifas ni los pasajeros de una
  reserva (Get Booking devuelve una mínima), emitir más de un boleto por reserva, `targetPcc`
  (cualquier PCC ve las mismas reservas) ni `session.command()`.

`examples/queue-review.mjs` es un ejemplo completo, y su test lo corre contra el fake.

#### Anonimizar respuestas grabadas

`createAnonymizer` aplica la regla con la que se grabaron las fixtures del SDK, para guardar las
respuestas de Sabre (por ejemplo, las de `onRawResponse`) sin datos de pasajeros:

```ts
import { createAnonymizer } from 'sabre-client/testing';

const anonymizer = createAnonymizer({ secrets: [pcc, username] });
const safe = anonymizer.anonymize(raw.body); // un sobre SOAP entero
anonymizer.maskParagraph(item.paragraph); // líneas en formato de host
if (anonymizer.leaks(safe).length > 0) throw new Error('quedan datos reales');
```

En un bundle de navegador, impórtalo de `sabre-client/anonymize`. Trae solo `createAnonymizer`,
`isSafeHostLine` y sus tipos, sin el fake ni las `queueFixtures`, que `sabre-client/testing` lleva
en un solo módulo (unos 230 KB) que los bundlers no pueden descartar:

```ts
import { isSafeHostLine } from 'sabre-client/anonymize';
```

- Cada localizador recibe un alias (`AAAAAA`, `AAAAAB`…), el mismo en todos los lugares donde
  aparece, también en los textos que pasen después por el mismo anonimizador. `PassengerName` pasa
  a `PASAJERO/UNO`, `Group` a `GRUPO`, `AgentSine` a `AAA` (salvo `SABRE`), `PseudoCityCode` a
  `XXXX`, `LNIATA` a `XXXXXX` y cada `secret` a `XXXX`.
- En las líneas en formato de host (`<Text>`, o `maskLine` y `maskParagraph`), solo quedan tal cual
  las de una lista blanca (`isSafeHostLine`: líneas vacías, avisos PIC como `011  SEE REMARKS`,
  títulos de sección, el fin de cola). En las demás, las letras pasan a `X` y los dígitos a `9`. La
  línea de firma conserva su forma, y su localizador solo si ya es un alias.
- `leaks(text)` lista los datos reales que siguen en `text` (`'secret'`, `'locator'`,
  `'name'`, `'pnrLine'`, `'token'`): úsalo antes de escribir un archivo.
- Usa un anonimizador por grabación. Es una regla, no una garantía: revisa lo que guardas.

## Manejo de errores

Todos los errores que lanza el SDK extienden `SabreError`:

| Clase | Cuándo | Campos extra |
| - | - | - |
| `SabreGatewayError` | Falla HTTP o del gateway (`ERR.2SG.*`, `401`, `429`, `5xx`, errores de OAuth), un fallo de red o un [timeout](#timeouts) (los dos sin `status`) | `protocol`, `status`, `code` |
| `SabreOrchestrationError` | Error de un servicio orquestado dentro de un `200` (`SP.*`) | `code` |
| `SabreBusinessError` | Error del catálogo propio de un servicio (p. ej. `No Availability`, una reserva que no se creó) | `service`, `code`, `warnings`, `errors` |
| `SabreSessionError` | Falla de la sesión SOAP de `SabreLegacy`, subclase de `SabreGatewayError` | `kind`: `'limit'` (más de 50 sesiones), `'invalid'`, `'expired'`, `'blocked'` |
| `SabreUncertainOutcomeError` | La emisión, el void o el cambio del PNR pudieron haberse hecho, o no (`tickets.fulfill`, `tickets.void`, `booking.cancel` con `VOID`, `reservation.confirmAirSegments`, `reservation.removeAirSegments`): verifica antes de reintentar | `operation`, `confirmationId`, `reason`, `tickets`, `requestedTickets`, `warnings` |
| `SabreTripSearchError` | Error de `Trip_SearchRQ` en `reservation.searchByUpdateDate`, subclase de `SabreBusinessError` | `reason`, `severity`, más los de `SabreBusinessError` |
| `SabreReservationUpdateError` | Una escritura de `reservation.confirmAirSegments` o `removeAirSegments` que no se hizo (error de Sabre o el chequeo local), subclase de `SabreBusinessError` | `reason`, `severity`, `expectedSegments`, `actualSegments`, más los de `SabreBusinessError` |
| `SabreWarning` | Aviso no fatal (p. ej. `category: WARNING` en Create Booking) | `service`, `code` |

Todos tienen `retryable`, que indica si la política de reintentos puede volver a intentar.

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

Con dos copias del paquete, como dos versiones en `node_modules` o un cliente que sobrevive a una
recarga en caliente, `instanceof` da `false` con los errores de la otra copia. `isSabreError(error)`
los reconoce igual, `SabreWarning` incluido. Para distinguir las clases, compara `name`:

```ts
import { isSabreError } from 'sabre-client';

if (isSabreError(error) && error.name === 'SabreBusinessError') {
  console.error(error.message, error.retryable);
}
```

Las dos copias tienen que ser `0.11.0` o posteriores. `isSabreError` solo cubre `SabreError` y sus
subclases: con el `TypeError` que lanza el SDK ante una entrada inválida da `false`.

> [!WARNING]
> `SabreError.raw` guarda el fragmento original de la respuesta, sin tocar, para debugging.
> **Puede contener credenciales o datos de pasajeros.** No es enumerable, así que no aparece en
> `JSON.stringify` ni en un spread, pero sigue accesible como `error.raw`. Nunca lo mandes a un
> logger, a un tracker de errores ni a un servicio de monitoreo sin sanitizarlo antes.

## Respuesta cruda

Toda operación REST (`air.bargainFinderMax`, `air.revalidateItinerary`, `air.getSeats`,
`booking.create`, `booking.get`, `booking.cancel`, `tickets.fulfill`, `tickets.verify` y
`tickets.void`), y toda
operación de `SabreLegacy`, acepta un
callback `onRawResponse` en sus
opciones, junto a `signal`. Recibe la respuesta de Sabre tal cual llegó, por ejemplo para
guardarla junto al resultado tipado. En `air.getSeats`, `operation` indica el endpoint que se
llamó (`air.getSeatsByPayload` o `air.getSeatsByPnrLocator`):

```ts
import type { SabreRawResponse } from 'sabre-client';

let raw: SabreRawResponse | undefined;
const booking = await sabre.booking.get({ confirmationId }, { onRawResponse: (r) => (raw = r) });
// raw: { operation: 'booking.get', protocol: 'rest', status, headers, body, attempts }
```

- Se llama **una vez**, con el último intento HTTP, antes de que la operación devuelva o lance.
  También se llama cuando la operación lanza `SabreBusinessError` (un `200` con `errors[]`) o
  `SabreGatewayError` (un no `2xx`). Si hubo reintentos, `attempts` cuenta todos los intentos HTTP.
- No se llama si ningún intento tuvo respuesta HTTP (error de red, abort), ni con las llamadas de
  token. Tras un `401`, recibe la respuesta del reintento con el token nuevo.
- Es síncrono y su retorno se ignora. Si lanza, el SDK lo atrapa, registra
  `sabre.request.rawResponseHookFailed` sin el body y la operación sigue: un callback que falla
  nunca hace que `booking.create` pierda su `confirmationId`. Para guardar de forma asíncrona,
  conserva el valor y escríbelo cuando la llamada vuelva.

En `SabreLegacy`, `protocol` es `'soap'`, `body` es el sobre SOAP completo, y `operation` es
`'openSession'`, `'close'`, `'ping'`, `'command'`, `'queue.<método>'`, `'reservation.history'`,
`'reservation.searchByUpdateDate'`, `'reservation.confirmAirSegments'`, `'reservation.removeAirSegments'` o `'reporting.dailySalesSummary'`. `tickets.verify` reporta `'booking.get'`, el Get Booking que corre. El token de la sesión
(`BinarySecurityToken`) se reemplaza por `[REDACTED]` donde aparezca. No se cambia nada más.

> [!WARNING]
> `body` es la respuesta cruda y **trae datos de pasajeros**. El SDK nunca lo manda al logger.
> Dónde lo guardas es tu responsabilidad.

## Request crudo

Las mismas operaciones aceptan `onRawRequest`, al lado de `onRawResponse`. Recibe lo que el SDK
mandó por la red, por ejemplo para mostrar el request real junto a la respuesta:

```ts
import type { SabreRawRequest } from 'sabre-client';

let sent: SabreRawRequest | undefined;
await sabre.booking.get({ confirmationId }, { onRawRequest: (r) => (sent = r) });
// sent: { operation: 'booking.get', protocol: 'rest', method, url, headers, body, attempts }
```

- `operation` es el mismo valor que recibe `onRawResponse`. `url` es la URL completa, con su query
  string. `headers` son los que se mandaron, **sin `Authorization`** (se quita el header entero).
  `body` es el texto que se mandó, o `undefined` si no hubo. En REST va tal cual; en
  `SabreLegacy` es el sobre SOAP completo con el `BinarySecurityToken` reemplazado por
  `[REDACTED]`, igual que en la respuesta.
- Se llama **una vez**, con el último intento que se mandó, antes de que la operación devuelva o
  lance y antes que `onRawResponse`. A diferencia de este, se llama también si ningún intento tuvo
  respuesta HTTP (error de red, abort), siempre que se haya mandado al menos uno. No se llama si la
  operación lanza antes de mandar nada (por ejemplo, un `TypeError` de validación).
- En SOAP, `eb:MessageId` y `eb:Timestamp` son nuevos en cada intento, así que el sobre que llega
  es el del último intento.
- No se llama con la autenticación: el request de token de OAuth, `openSession`
  (`SessionCreateRQ`, cuyo sobre lleva la contraseña del EPR) y `close` (`SessionCloseRQ`).
- Es síncrono y su retorno se ignora. Si lanza, el SDK registra
  `sabre.request.rawRequestHookFailed` sin el body y la operación sigue.

> [!WARNING]
> `body` y `url` **traen datos de pasajeros** (localizadores, nombres, contactos). El SDK nunca los
> manda al logger. Dónde los guardas es tu responsabilidad.

## Reintentos

Solo se reintentan las operaciones idempotentes: Bargain Finder Max y Revalidate Itinerary
(ambas son `POST` de solo lectura), además de Get Booking y `tickets.verify`. Create Booking,
Cancel Booking, `tickets.fulfill` y `tickets.void` nunca se reintentan. Los reintentos usan
backoff exponencial con full jitter y un piso de 500 ms, ante `429`, `500`, `503`, `504`,
`SP.PROVIDER_ERROR` y los errores temporales del catálogo de Bargain Finder Max.

En `SabreLegacy`, `count`, `list`, `ping`, `reservation.history`, `reservation.searchByUpdateDate` y
`reporting.dailySalesSummary` son lecturas y se reintentan ante fallos transitorios.
Las operaciones que mueven el cursor de la cola (`access`, `ignore`, `remove`, `place`, `exit`) se
reintentan solo ante los `USG_*_BUSY`, que se toman como señal de que Sabre no procesó el request, y ante
`PREVIOUS ENTRY ACTIVE` (3 × 1 s). Nunca se reintentan después de un fallo de red, porque el PNR
pudo haberse movido: el estado de la cola pasa a `'unknown'`. El Update de
`reservation.confirmAirSegments` y `removeAirSegments` no se reintenta nunca, tampoco ante `PREVIOUS ENTRY ACTIVE`: hace
el commit en la misma llamada.

Una lectura REST que [vence](#timeouts) se reintenta igual que una que falló por la red. En una sesión
SOAP no se reintenta nada después de un timeout.

## Timeouts

Cada intento HTTP tiene 80 s para terminar, con la lectura del cuerpo incluida, por REST y por SOAP.
Se cambia con `timeoutInMs`, en el cliente o en una sola llamada; manda la llamada:

```ts
const sabre = new Sabre({ environment, credentials, timeoutInMs: 60_000 });
await sabre.booking.get({ confirmationId }, { timeoutInMs: 20_000 });
```

Admite un número mayor que 0 y de hasta 2147483647 (el tope de `setTimeout`), o `Infinity` para
desactivarlo. Cualquier otro valor, también `0`, lanza `TypeError`.

| Qué venció | Error | Se reintenta |
| - | - | - |
| Una lectura REST | `SabreGatewayError` con `retryable: true` | Sí, según la [política de reintentos](#reintentos) |
| Una lectura en una sesión SOAP (`ping`, `queue.count`, `reservation.history`, `session.command` con `idempotent`…) | `SabreGatewayError` con `retryable: false`: no la repitas en la misma sesión | Nunca |
| `tickets.fulfill`, `tickets.void`, `booking.cancel` con `VOID`, o el Update de `reservation.confirmAirSegments` y `removeAirSegments` | `SabreUncertainOutcomeError` con `reason: 'TRANSPORT'` | Nunca |
| Cualquier otra escritura (`booking.create`, `booking.cancel`, `openSession`, el cursor de la cola, `queue.place`, `session.command` sin `idempotent`) | `SabreGatewayError` con `retryable: false`: Sabre pudo haberla hecho, así que revisa primero | Nunca |

En el `SabreGatewayError` de un timeout, `cause.name` es `'TimeoutError'` y no hay `status`.

- **El timeout es por intento, no por operación.** Con los valores por defecto, una lectura REST que se
  cuelga siempre tarda en fallar 4 intentos × 80 s, más hasta 3,5 s de esperas: **323,5 s**. Para
  limitar la operación entera, pasa un `signal` (`AbortSignal.timeout(ms)`) o baja
  `retry.maxRetries`.
- **Tu `signal` sigue funcionando**, y corta lo que ocurra primero. Un abort tuyo nunca se
  reintenta y lanza el `reason` del `signal` tal cual, o `SabreUncertainOutcomeError` con
  `reason: 'ABORTED'` en las operaciones que pueden quedar inciertas.
- **La petición del token usa el `timeoutInMs` del cliente, no el de la llamada**, y tiene sus
  propios reintentos, porque la comparten las llamadas simultáneas. Una llamada con un plazo corto
  puede tardar más si primero hay que pedir el token, y tu `signal` tampoco corta esa espera.
- **Un `openSession` que vence puede dejar una sesión huérfana.** Sabre pudo haberla abierto, pero su
  token nunca llegó, así que nadie puede cerrarla: queda abierta hasta que venza por inactividad y
  cuenta para el límite de 50. No la reabras en bucle. Lo mismo vale para `withSession`.
- **Después de un `queue.place` que vence**, el PNR puede estar ya en la cola. Revisa antes de volver a
  colocarlo.
- **`withSession` puede entregar el error después del timeout de la llamada.** Antes cierra la sesión,
  y ese cierre usa el `timeoutInMs` del cliente: si Sabre está colgado, un
  `session.command` con `timeoutInMs: 5_000` tarda 85 s en fallar, con los valores por defecto. Para
  evitarlo, baja el `timeoutInMs` del cliente, o usa `openSession` y `session.close({ timeoutInMs })`.
- **En una sesión SOAP, un timeout no detiene el trabajo en Sabre**, y la sesión puede no servir para
  la llamada siguiente: la entrada anterior puede seguir en curso. Por eso el SDK no reintenta ahí, ni
  siquiera una lectura. Para volver a intentar, cierra la sesión y abre otra. El SDK no marca la sesión
  como inutilizable ni manda `eb:Timeout`.
- **`queue.process` sale de la cola también después de un timeout.** Manda `QXI` en la misma sesión, que
  también puede fallar o vencer: con los valores por defecto, el error original puede tardar 80 s más.
- **Con `keepAlive`, una llamada puede esperar al ping.** Una llamada hecha con el ping en vuelo lo
  espera: hasta 80 s si el ping se cuelga (el `timeoutInMs` del cliente), y ni el `timeoutInMs` ni el
  `signal` de la llamada acortan esa espera. El ping no se repite después de un timeout: registra
  `sabre.session.keepAliveFailed` y `keepAlive` se apaga.

## Reutilizar el token

Por defecto el token vive en memoria, uno por instancia de `Sabre`. Para compartirlo entre
procesos (scripts, funciones serverless), pasa un `tokenStore`. El SDK no trae ninguna
implementación:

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

`key` identifica el entorno, la versión de OAuth y un hash de la identidad de la credencial,
así que un mismo store sirve a varios clientes. No contiene secretos, pero el token guardado sí
lo es: protegerlo te toca a ti. Si `get` o `set` lanzan, el SDK sigue con su caché en memoria.

## Logging

No hay logging salvo que pases un `logger`. Es compatible con `console` y `winston`; con `pino`,
invierte los argumentos:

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

El SDK registra eventos estructurados (`sabre.request.start`, `sabre.request.end`,
`sabre.request.retry`, `sabre.request.rawResponseHookFailed`,
`sabre.request.rawRequestHookFailed`, `sabre.auth.token.refresh`,
`sabre.auth.token.store`, `sabre.booking.seat.priced`, `sabre.session.open`,
`sabre.session.close`, `sabre.session.closeFailed`, `sabre.session.keepAliveFailed`,
`sabre.session.command`, `sabre.queue.exitTolerated`, `sabre.queue.exitFailed`,
`sabre.reservation.ignoreFailed`) y nunca los bodies
crudos de request o response. Los secretos, el header `Authorization` y los datos de pasajeros
se redactan siempre antes de llegar a tu logger.

## Changelog

Ver [CHANGELOG.md](./CHANGELOG.md).

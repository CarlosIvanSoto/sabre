// Bargain Finder Max, Revalidate Itinerary y Get Seats en el fake de `sabre-client/testing` (#326).
// Todo sale del request, sin estado: los mismos vuelos y precios en la búsqueda, la revalidación, la
// reserva y el boleto. La forma es la mínima que mapea el SDK, según las fixtures de CERT; los datos
// son ficticios (aerolínea `XX`, conexión en `ZZZ`). Solo Web Standard APIs.
import type { SeatAvailabilityResponse, SeatMap, SeatPassengerRs, SeatSegmentRs } from '../air/get-seats.js';
import type {
  FareComponentDesc,
  LegDesc,
  RawFareComponent,
  RawGroupedItineraryResponse,
  RawItinerary,
  RawPassengerInfo,
  ScheduleDesc,
} from '../air/grouped-itinerary.js';
import type { BookingFlight } from '../booking/booking-types.js';

/** Lo que la parte de shopping registra en `calls`. */
export type ShoppingFakeCommand = 'bargainFinderMax' | 'revalidateItinerary' | 'getSeats';

/** Un vuelo de una reserva del fake. Los de una reserva sembrada no tienen ruta ni fecha. */
export type FakeFlight = Partial<BookingFlight>;

/** Un vuelo ya fijado, con fechas y horas locales sin offset (`YYYY-MM-DDTHH:MM:SS`). */
interface Flight {
  airline: string;
  operating: string;
  number: number;
  from: string;
  to: string;
  departure: string;
  arrival: string;
  bookingClass: string;
}

interface Passenger {
  code: string;
  quantity: number;
}

type Node = Record<string, unknown>;

export const FAKE_AIRLINE = 'XX';
const HUB = 'ZZZ';
const CURRENCY = 'USD';
const SEAT_PRICE = '35.00';
const MAX_LEGS = 10;
const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

/**
 * El horario del fake, por número de vuelo del primer tramo; cada tramo siguiente suma 10 (`111` es
 * el primer directo del regreso). `101` y `102` son directos, y `201` con `202`, una conexión.
 */
const SCHEDULE: Readonly<Record<number, { departure: string; arrival: string }>> = {
  101: { departure: '08:00:00', arrival: '10:00:00' },
  102: { departure: '14:00:00', arrival: '16:00:00' },
  201: { departure: '09:00:00', arrival: '10:30:00' },
  202: { departure: '12:00:00', arrival: '13:30:00' },
};
const DIRECT = [[101], [102]];
const CONNECTION = [201, 202];

const scheduleOf = (number: number) => SCHEDULE[Math.floor(number / 100) * 100 + (number % 10)];

/** El precio por pasajero de un vuelo, con impuestos: sale solo del número, igual en todos los pasos. */
const flightFare = (number: number): number => 90 + 10 * (number % 10);

/**
 * El total por pasajero de unos vuelos de la búsqueda del fake, o `undefined` si alguno no lo es: su
 * número y su hora de salida tienen que estar en `SCHEDULE`.
 */
export function fakeFare(flights: readonly FakeFlight[]): string | undefined {
  const own = flights.every((flight) => flight.fromAirportCode !== undefined && fakeArrival(flight) !== undefined);
  if (flights.length === 0 || !own) return undefined;
  return flights.reduce((sum, flight) => sum + flightFare(flight.flightNumber ?? 0), 0).toFixed(2);
}

/** La llegada de un vuelo del horario del fake: el request de Create Booking no la trae. */
export function fakeArrival(flight: FakeFlight): Pick<BookingFlight, 'arrivalDate' | 'arrivalTime'> | undefined {
  const { airlineCode, flightNumber, departureDate, departureTime } = flight;
  const schedule = airlineCode === FAKE_AIRLINE && flightNumber !== undefined ? scheduleOf(flightNumber) : undefined;
  if (schedule === undefined || departureDate === undefined || schedule.departure !== departureTime) return undefined;
  return { arrivalDate: departureDate, arrivalTime: schedule.arrival };
}

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Un 400, y no un `throw` dentro de `fetch`: el SDK lo tomaría por un fallo de red. */
const notSimulated = (description: string): Response => json(400, { errors: [{ code: 'NOT_SIMULATED', description: `sabre-client/testing: ${description}` }] });

const object = (value: unknown): Node => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Node) : {});
const objects = (value: unknown): Node[] => (Array.isArray(value) ? value.map(object) : []);
const string = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);
const location = (value: unknown): string | undefined => string(object(value).LocationCode);
const dateTime = (value: unknown): string | undefined => {
  const text = string(value);
  if (text === undefined || !LOCAL_DATE_TIME.test(text)) return undefined;
  return text.length === 16 ? `${text}:00` : text;
};
const minutesBetween = (from: string, to: string): number => (Date.parse(`${to}Z`) - Date.parse(`${from}Z`)) / 60_000;
const daysBetween = (from: string, to: string): number => minutesBetween(`${from.slice(0, 10)}T00:00:00`, `${to.slice(0, 10)}T00:00:00`) / 1440;

function passengersOf(rq: Node): Passenger[] {
  const types = objects(object(rq.TravelerInfoSummary).AirTravelerAvail).flatMap((avail) => objects(avail.PassengerTypeQuantity));
  const passengers = types.map((type) => ({ code: string(type.Code) ?? 'ADT', quantity: typeof type.Quantity === 'number' ? type.Quantity : 1 }));
  return passengers.length > 0 ? passengers : [{ code: 'ADT', quantity: 1 }];
}

/** Arma `groupedItineraryResponse` con sus `ref`. Cada itinerario es una lista de tramos con sus vuelos. */
function groupedItinerary(itineraries: readonly Flight[][][], passengers: readonly Passenger[], revalidated: boolean): Response {
  const scheduleDescs: ScheduleDesc[] = [];
  const legDescs: LegDesc[] = [];
  const fareComponentDescs: FareComponentDesc[] = [];

  const addLeg = (flights: Flight[]): { ref: number } => {
    const schedules = flights.map((flight) => {
      const id = scheduleDescs.length + 1;
      const nextDay = daysBetween(flight.departure, flight.arrival);
      const elapsedTime = minutesBetween(flight.departure, flight.arrival);
      scheduleDescs.push({
        id,
        stopCount: 0,
        eTicketable: true,
        // Con las horas de otra zona, la resta local puede dar negativa: entonces no se manda.
        ...(elapsedTime > 0 ? { elapsedTime } : {}),
        departure: { airport: flight.from, time: `${flight.departure.slice(11)}+00:00` },
        arrival: { airport: flight.to, time: `${flight.arrival.slice(11)}+00:00`, ...(nextDay === 0 ? {} : { dateAdjustment: nextDay }) },
        carrier: { marketing: flight.airline, marketingFlightNumber: flight.number, operating: flight.operating },
      });
      const departureDateAdjustment = daysBetween(flights[0]!.departure, flight.departure);
      return { ref: id, ...(departureDateAdjustment === 0 ? {} : { departureDateAdjustment }) };
    });
    const elapsedTime = minutesBetween(flights[0]!.departure, flights.at(-1)!.arrival);
    legDescs.push({ id: legDescs.length + 1, ...(elapsedTime > 0 ? { elapsedTime } : {}), schedules });
    return { ref: legDescs.length };
  };

  const addFareComponent = (flights: Flight[], passengerType: string): RawFareComponent => {
    const id = fareComponentDescs.length + 1;
    fareComponentDescs.push({
      id,
      governingCarrier: flights[0]!.airline,
      fareBasisCode: `${flights[0]!.bookingClass}FAKE`,
      farePassengerType: passengerType,
      cabinCode: 'Y',
      segments: flights.map(() => ({ segment: {} })),
    });
    return {
      ref: id,
      beginAirport: flights[0]!.from,
      endAirport: flights.at(-1)!.to,
      segments: flights.map((flight) => ({ segment: { bookingCode: flight.bookingClass, cabinCode: 'Y', seatsAvailable: 9 } })),
    };
  };

  const raw = itineraries.map((legs, index): RawItinerary => {
    const perPassenger = legs.flat().reduce((sum, flight) => sum + flightFare(flight.number), 0);
    // Un 10 % de impuestos: los precios son múltiplos de 10, así que no hay redondeo.
    const amounts = (count: number) => ({
      totalTaxAmount: (perPassenger / 10) * count,
      currency: CURRENCY,
      baseFareAmount: (perPassenger - perPassenger / 10) * count,
      baseFareCurrency: CURRENCY,
    });
    const passengerInfoList = passengers.map(({ code, quantity }): { passengerInfo: RawPassengerInfo } => ({
      passengerInfo: {
        passengerType: code,
        passengerNumber: quantity,
        fareComponents: legs.map((flights) => addFareComponent(flights, code)),
        passengerTotalFare: { totalFare: perPassenger, ...amounts(1) },
      },
    }));
    const count = passengers.reduce((sum, { quantity }) => sum + quantity, 0);
    return {
      id: index + 1,
      ...(revalidated ? { currentItinerary: true } : {}),
      legs: legs.map(addLeg),
      pricingInformation: [
        {
          distributionModel: 'ATPCO',
          fare: {
            validatingCarrierCode: legs[0]![0]!.airline,
            eTicketable: true,
            passengerInfoList,
            totalFare: { totalPrice: perPassenger * count, ...amounts(count) },
          },
        },
      ],
    };
  });

  const groupedItineraryResponse: RawGroupedItineraryResponse = {
    version: 'FAKE',
    messages: [],
    statistics: { itineraryCount: raw.length },
    scheduleDescs,
    legDescs,
    fareComponentDescs,
    itineraryGroups: [
      {
        groupDescription: {
          legDescriptions: itineraries[0]!.map((flights) => ({
            departureDate: flights[0]!.departure.slice(0, 10),
            departureLocation: flights[0]!.from,
            arrivalLocation: flights.at(-1)!.to,
          })),
        },
        itineraries: raw,
      },
    ],
  };
  return json(200, { groupedItineraryResponse });
}

function bargainFinderMax(rq: Node): Response {
  const legs: Array<{ from: string; to: string; date: string }> = [];
  for (const [index, leg] of objects(rq.OriginDestinationInformation).entries()) {
    const from = location(leg.OriginLocation);
    const to = location(leg.DestinationLocation);
    const departure = dateTime(leg.DepartureDateTime);
    if (from === undefined || to === undefined || departure === undefined) {
      return notSimulated(
        `Bargain Finder Max needs OriginLocation, DestinationLocation and DepartureDateTime (YYYY-MM-DDTHH:MM:SS) in OriginDestinationInformation[${index}]`,
      );
    }
    legs.push({ from, to, date: departure.slice(0, 10) });
  }
  if (legs.length === 0 || legs.length > MAX_LEGS) return notSimulated(`Bargain Finder Max needs 1 to ${MAX_LEGS} OriginDestinationInformation`);

  const flight = (base: number, legIndex: number, from: string, to: string): Flight => {
    const { departure, arrival } = SCHEDULE[base]!;
    const { date } = legs[legIndex]!;
    return {
      airline: FAKE_AIRLINE,
      operating: FAKE_AIRLINE,
      number: base + 10 * legIndex,
      from,
      to,
      departure: `${date}T${departure}`,
      arrival: `${date}T${arrival}`,
      bookingClass: 'Y',
    };
  };
  const options = object(rq.TravelPreferences).MaxStopsQuantity === 0 ? DIRECT : [...DIRECT, CONNECTION];
  const itineraries = options.map((numbers) =>
    legs.map(({ from, to }, legIndex) => numbers.map((base, i) => flight(base, legIndex, i === 0 ? from : HUB, i === numbers.length - 1 ? to : HUB))),
  );
  return groupedItinerary(itineraries, passengersOf(rq), false);
}

function revalidateItinerary(rq: Node): Response {
  const legs: Flight[][] = [];
  for (const [index, leg] of objects(rq.OriginDestinationInformation).entries()) {
    const flights: Flight[] = [];
    for (const item of objects(object(leg.TPA_Extensions).Flight)) {
      const airline = string(object(item.Airline).Marketing);
      const from = location(item.OriginLocation);
      const to = location(item.DestinationLocation);
      const departure = dateTime(item.DepartureDateTime);
      const arrival = dateTime(item.ArrivalDateTime);
      const bookingClass = string(item.ClassOfService);
      if (
        airline === undefined ||
        from === undefined ||
        to === undefined ||
        departure === undefined ||
        arrival === undefined ||
        bookingClass === undefined ||
        typeof item.Number !== 'number'
      ) {
        return notSimulated(`Revalidate Itinerary needs every field of OriginDestinationInformation[${index}].TPA_Extensions.Flight[]`);
      }
      const operating = string(object(item.Airline).Operating) ?? airline;
      flights.push({ airline, operating, number: item.Number, from, to, departure, arrival, bookingClass });
    }
    if (flights.length === 0) return notSimulated(`Revalidate Itinerary needs OriginDestinationInformation[${index}].TPA_Extensions.Flight[]`);
    legs.push(flights);
  }
  if (legs.length === 0) return notSimulated('Revalidate Itinerary needs OriginDestinationInformation');
  return groupedItinerary([legs], passengersOf(rq), true);
}

/**
 * El mapa ficticio, igual para todos los vuelos: `10A` y `10C` se cobran, `10B` está ocupado, `11C`
 * es solo de consulta (`displayOnly`) y los demás son libres y sin cargo.
 */
function seatMaps(segments: SeatSegmentRs[], requested: SeatSegmentRs[], passengers: SeatPassengerRs[], currencyCode: string): Response {
  const passengerRefs = passengers.map(({ id }) => id);
  const response: SeatAvailabilityResponse = {
    segments,
    passengers,
    serviceDefinitions: [{ id: 'sd-1', commercialName: 'SEAT ASSIGNMENT', groupCode: 'SA', serviceCode: '0B5' }],
    priceDefinitions: [{ id: '1', currencyCode, totalPrice: { amount: SEAT_PRICE, amountWithoutTaxes: SEAT_PRICE, taxesTotal: '0.00' } }],
    offerItems: requested.map(({ id }, i) => ({
      id: `offer-${i + 1}`,
      serviceDefinitionRef: 'sd-1',
      priceDefinitionRef: '1',
      segmentRefs: [id],
      passengerRefs,
    })),
    displayOnlyItems: requested.map(({ id }, i) => ({
      id: `display-${i + 1}`,
      serviceDefinitionRef: 'sd-1',
      segmentRefs: [id],
      passengerRefs,
      displayOnlyReason: 'Restricted' as const,
    })),
    seatMaps: requested.map(({ id }, i): SeatMap => {
      const paid = { characteristics: [{ code: 'CH', description: 'ChargeableSeat' }], occupationStatusCode: 'F', offerItemRefIds: [`offer-${i + 1}`] };
      const free = (column: string) => ({ column, occupationStatusCode: 'F' });
      return {
        segmentRef: id,
        cabinCompartments: [
          {
            firstRow: 10,
            lastRow: 12,
            columnIds: ['A', 'B', 'C'],
            cabinCode: 'Y',
            cabinName: 'Economy',
            seatRows: [
              {
                row: 10,
                seats: [
                  { column: 'A', ...paid },
                  { column: 'B', occupationStatusCode: 'O' },
                  { column: 'C', ...paid },
                ],
              },
              { row: 11, seats: [free('A'), free('B'), { ...free('C'), displayOnlyItemRefIds: [`display-${i + 1}`] }] },
              { row: 12, seats: [free('A'), free('B'), free('C')] },
            ],
          },
        ],
      };
    }),
  };
  return json(200, { response });
}

/** Los segmentos pedidos: todos si no hay lista. `undefined` si alguno no existe. */
function pick(segments: SeatSegmentRs[], ids: unknown, idOf: (segment: SeatSegmentRs) => string | undefined): SeatSegmentRs[] | undefined {
  if (!Array.isArray(ids) || ids.length === 0) return segments;
  const found = segments.filter((segment) => ids.includes(idOf(segment)));
  return found.length === new Set(ids).size ? found : undefined;
}

function seatsByPayload(request: Node): Response {
  const segments = objects(request.segments).map(({ hasRecordCreateTag: _tag, ...segment }) => segment as unknown as SeatSegmentRs);
  if (segments.length === 0) return notSimulated('Get Seats needs segments');
  const requested = pick(segments, request.returnSeatMapsOnlyForSegmentRefs, ({ id }) => id);
  if (requested === undefined) return notSimulated('Get Seats: returnSeatMapsOnlyForSegmentRefs has an id that is not in segments');
  // Sin nombres: el fake no repite datos de pasajeros.
  const passengers = objects(request.passengers).map(
    ({ id, passengerType }): SeatPassengerRs => ({ id: String(id), ...(typeof passengerType === 'string' ? { passengerType } : {}) }),
  );
  return seatMaps(segments, requested, passengers, string(request.currencyCode) ?? CURRENCY);
}

function seatsByPnrLocator(request: Node, flights: readonly FakeFlight[] | undefined): Response {
  if (flights === undefined) {
    // El 502 de CERT con un PNR que no existe (2026-11-04).
    const description = 'Error occurred while invoking service (SID:2) PNR not found, code: 100123, severity: MODERATE';
    return json(502, { errors: [{ type: 'DOWNLINE_ERROR', description }] });
  }
  const segments: SeatSegmentRs[] = [];
  for (const [index, flight] of flights.entries()) {
    const { itemId, airlineCode, flightNumber, fromAirportCode, toAirportCode, departureDate, departureTime, arrivalDate, arrivalTime, bookingClass } = flight;
    if (
      itemId === undefined ||
      airlineCode === undefined ||
      flightNumber === undefined ||
      fromAirportCode === undefined ||
      toAirportCode === undefined ||
      departureDate === undefined ||
      bookingClass === undefined
    ) {
      return notSimulated('Get Seats by pnrLocator needs a booking made with booking.create and complete flights: a seeded booking has no route');
    }
    segments.push({
      id: `segment_ancs_${index + 1}`,
      bookingAirlineCode: airlineCode,
      bookingFlightNumber: flightNumber,
      departureAirportCode: fromAirportCode,
      arrivalAirportCode: toAirportCode,
      departureDate,
      ...(departureTime === undefined ? {} : { departureTime: departureTime.slice(0, 5) }),
      ...(arrivalDate === undefined ? {} : { arrivalDate }),
      ...(arrivalTime === undefined ? {} : { arrivalTime: arrivalTime.slice(0, 5) }),
      bookingClassCode: bookingClass,
      reservationSegmentId: itemId,
    });
  }
  if (segments.length === 0) return notSimulated('Get Seats by pnrLocator: the booking has no flights left');
  const requested = pick(segments, request.returnSeatMapsOnlyForSegmentIds, ({ reservationSegmentId }) => reservationSegmentId);
  if (requested === undefined) return notSimulated('Get Seats: returnSeatMapsOnlyForSegmentIds has an id that is not an itemId of the booking');
  const passengers = [{ id: 'pnr_pax_1', passengerType: 'ADT', givenName: 'TEST', surname: 'PASSENGER' }];
  return seatMaps(segments, requested, passengers, string(request.currencyCode) ?? CURRENCY);
}

/** Atiende las rutas de shopping. Devuelve `undefined` si la ruta no es una de ellas. */
export function createShoppingHandler(
  flightsOf: (locator: string) => readonly FakeFlight[] | undefined,
  record: (command: ShoppingFakeCommand, locator?: string) => void,
): (path: string, request: Record<string, unknown>) => Response | undefined {
  return (path, request) => {
    switch (path) {
      case '/v5/offers/shop':
        record('bargainFinderMax');
        return bargainFinderMax(object(request.OTA_AirLowFareSearchRQ));
      case '/v5/shop/flights/revalidate':
        record('revalidateItinerary');
        return revalidateItinerary(object(request.OTA_AirLowFareSearchRQ));
      case '/v3/offers/getseats/byReservationPayload':
        record('getSeats');
        return seatsByPayload(request);
      case '/v3/offers/getseats/byPnrLocator': {
        const locator = String(request.pnrLocator ?? '');
        record('getSeats', locator);
        return seatsByPnrLocator(request, flightsOf(locator));
      }
      default:
        return undefined;
    }
  };
}

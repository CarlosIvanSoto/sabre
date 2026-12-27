// BFM, Revalidate Itinerary y Get Seats en el fake de sabre-client/testing (#326).
import { describe, expect, it } from 'vitest';
import { airBookingFlow, oneWaySearch, SYNTHETIC_TRAVELER } from '../examples/air-booking-flow.mjs';
import {
  type BargainFinderMaxRequest,
  buildBookingFlightDetails,
  buildRevalidateItineraryRequest,
  buildSeatAvailabilityRequest,
  type GetSeatsResponse,
  Sabre,
} from '../src/index.js';
import { createQueueFake, type QueueFakeOptions } from '../src/testing/index.js';
import { config } from './helpers.js';

function client(options: QueueFakeOptions = {}) {
  const fake = createQueueFake({ now: () => new Date('2026-03-12T16:00:00Z'), ...options });
  return { fake, sabre: new Sabre(config({ fetch: fake.fetch, retry: { maxRetries: 0 } })) };
}

const oneWay = (maxStops = 1) =>
  oneWaySearch({ pcc: 'XXXX', origin: 'AAA', destination: 'BBB', departureDateTime: '2026-05-10T10:00:00', maxStops }) as BargainFinderMaxRequest;

function roundTrip(
  passengers = [
    { Code: 'ADT', Quantity: 2 },
    { Code: 'CNN', Quantity: 1 },
  ],
): BargainFinderMaxRequest {
  const search = oneWay();
  const rq = search.OTA_AirLowFareSearchRQ;
  rq.OriginDestinationInformation.push({
    DepartureDateTime: '2026-05-17T10:00:00',
    OriginLocation: { LocationCode: 'BBB' },
    DestinationLocation: { LocationCode: 'AAA' },
  });
  rq.TravelerInfoSummary.AirTravelerAvail = [{ PassengerTypeQuantity: passengers }];
  return search;
}

const seat = ({ response }: GetSeatsResponse, number: string, segmentRef?: string) =>
  response.seatMaps
    .filter((map) => segmentRef === undefined || map.segmentRef === segmentRef)
    .flatMap((map) => map.cabinCompartments ?? [])
    .flatMap((cabin) => cabin.seatRows ?? [])
    .flatMap((row) => row.seats.map((item) => ({ ...item, number: `${row.row}${item.column}` })))
    .find((item) => item.number === number);

const fulfillRequest = (confirmationId: string) => ({
  confirmationId,
  fulfillments: [{ payment: { primaryFormOfPayment: 1 } }],
  formsOfPayment: [{ type: 'CASH' as const }],
  designatePrinters: [{ profileNumber: 1 }],
});

describe('W4 de punta a punta contra el fake', () => {
  it('búsqueda → revalidación → asientos → reserva → emisión → void', async () => {
    const { fake, sabre } = client();
    const flow = await airBookingFlow(sabre, { search: oneWay(), seats: true, book: true });
    expect(flow).toMatchObject({
      itineraries: 3,
      skipped: [],
      flights: 'XX101 AAA→BBB',
      searchPrice: '100 USD',
      revalidatedPrice: '100 USD',
      seats: [{ segmentIndex: 1, travelerIndex: 1, number: '11A' }],
    });
    const confirmationId = (flow.booking as unknown as { confirmationId: string }).confirmationId;

    const booking = await sabre.booking.get({ confirmationId });
    expect(booking.startDate).toBe('2026-05-10');
    expect(booking.flights).toEqual([
      {
        itemId: '1',
        flightNumber: 101,
        airlineCode: 'XX',
        fromAirportCode: 'AAA',
        toAirportCode: 'BBB',
        departureDate: '2026-05-10',
        departureTime: '08:00:00',
        arrivalDate: '2026-05-10',
        arrivalTime: '10:00:00',
        bookingClass: 'Y',
        flightStatusCode: 'HK',
        flightStatusName: 'Confirmed',
        seats: [{ number: '11A', statusCode: 'HK', statusName: 'Confirmed' }],
      },
    ]);
    const byLocator = await sabre.air.getSeats({ pnrLocator: confirmationId });
    expect(byLocator.response.segments[0]).toMatchObject({ bookingFlightNumber: 101, reservationSegmentId: booking.flights![0]!.itemId });

    fake.ticketing.next({ fulfill: { downline: 'COMMISSION_REQUIRED' } });
    await expect(sabre.tickets.fulfill(fulfillRequest(confirmationId))).rejects.toMatchObject({ reason: 'DOWNLINE_SERVICE_ERROR' });
    const issued = await sabre.tickets.fulfill(fulfillRequest(confirmationId));
    expect(issued).toMatchObject({ status: 'issued', tickets: [{ payment: { total: '100.00', currencyCode: 'USD' } }] });
    const number = issued.tickets[0]!.number;

    fake.ticketing.next({ void: { uncertain: 'GATEWAY_5XX', voided: false } });
    await expect(sabre.tickets.void({ tickets: [number] })).rejects.toMatchObject({ reason: 'GATEWAY_5XX' });
    await expect(sabre.tickets.verify({ confirmationId, expectedTickets: [number] })).resolves.toMatchObject({ status: 'issued' });
    const voided = await sabre.booking.cancel({ confirmationId, cancelAll: true, flightTicketOperation: 'VOID' });
    expect(voided.voidedTickets).toEqual([number]);
    await expect(sabre.tickets.verify({ confirmationId })).resolves.toMatchObject({ status: 'notFound' });

    expect(fake.calls.map((call) => call.command)).toEqual([
      'token',
      'bargainFinderMax',
      'revalidateItinerary',
      'getSeats',
      'createBooking',
      'getBooking',
      'getSeats',
      'fulfill',
      'fulfill',
      'voidTickets',
      'getBooking',
      'cancelBooking',
      'getBooking',
    ]);
    expect(fake.calls[6]).toEqual({ command: 'getSeats', locator: confirmationId });
  });

  it('ida y vuelta con conexión y tres pasajeros: los mismos vuelos y precios en todos los pasos', async () => {
    const { sabre } = client();
    const search = roundTrip();
    const found = await sabre.air.bargainFinderMax(search);
    const group = found.itineraryGroups[0]!;
    const itinerary = group.itineraries[2]!;
    expect(itinerary.legs.map((leg) => leg.schedules.map((s) => `${s.carrier.marketingFlightNumber} ${s.departure.airport}-${s.arrival.airport}`))).toEqual([
      ['201 AAA-ZZZ', '202 ZZZ-BBB'],
      ['211 BBB-ZZZ', '212 ZZZ-AAA'],
    ]);

    const revalidated = await sabre.air.revalidateItinerary(buildRevalidateItineraryRequest({ search, group, itinerary }));
    const exact = { group: revalidated.itineraryGroups[0]!, itinerary: revalidated.itineraryGroups[0]!.itineraries[0]! };
    expect(exact.group.groupDescription).toEqual(group.groupDescription);
    const legs = (value: typeof itinerary) => value.legs.map((leg) => leg.schedules.map(({ id: _id, ...schedule }) => schedule));
    expect(legs(exact.itinerary)).toEqual(legs(itinerary));
    const fare = exact.itinerary.pricingInformation[0]!.fare;
    expect(fare.totalFare).toEqual(itinerary.pricingInformation[0]!.fare.totalFare);
    expect(fare.totalFare).toMatchObject({ totalPrice: 1260, totalTaxAmount: 126, baseFareAmount: 1134, currency: 'USD' });
    expect(fare.passengerInfoList.map(({ passengerInfo: p }) => [p.passengerType, p.passengerNumber, p.passengerTotalFare?.totalFare])).toEqual([
      ['ADT', 2, 420],
      ['CNN', 1, 420],
    ]);

    const seatRequest = buildSeatAvailabilityRequest(exact);
    const seats = await sabre.air.getSeats(seatRequest);
    expect(seats.response.seatMaps.map((map) => map.segmentRef)).toEqual(['S1', 'S2', 'S3', 'S4']);
    expect(seats.response.passengers.map((p) => p.passengerType)).toEqual(['ADT', 'ADT', 'CNN']);

    const flightDetails = buildBookingFlightDetails({ ...exact, seatAvailability: seats });
    const { confirmationId } = await sabre.booking.create({ flightDetails, travelers: [SYNTHETIC_TRAVELER] } as never);
    const booking = await sabre.booking.get({ confirmationId });
    expect(booking.flights?.map((f) => `${f.itemId} ${f.flightNumber} ${f.departureDate} ${f.arrivalTime}`)).toEqual([
      '1 201 2026-05-10 10:30:00',
      '2 202 2026-05-10 13:30:00',
      '3 211 2026-05-17 10:30:00',
      '4 212 2026-05-17 13:30:00',
    ]);
    const issued = await sabre.tickets.fulfill(fulfillRequest(confirmationId));
    expect(issued.tickets[0]!.payment?.total).toBe('420.00');
  });
});

describe('El precio del boleto en el fake', () => {
  it.each([
    ['de la búsqueda', { flightNumber: 102, departureTime: '14:00' }, '110.00'],
    ['de la búsqueda, en el segundo tramo', { flightNumber: 112, departureTime: '14:00' }, '110.00'],
    ['con un número que la búsqueda no da', { flightNumber: 100, departureTime: '08:00' }, '100.00'],
    ['con otra hora de salida', { flightNumber: 102, departureTime: '15:00' }, '100.00'],
    ['de otra aerolínea', { flightNumber: 102, departureTime: '14:00', airlineCode: 'YY' }, '100.00'],
  ])('un vuelo %s', async (_name, changes, total) => {
    const { sabre } = client();
    const flight = { airlineCode: 'XX', fromAirportCode: 'AAA', toAirportCode: 'BBB', departureDate: '2026-05-10', bookingClass: 'Y', ...changes };
    const { confirmationId } = await sabre.booking.create({ flightDetails: { flights: [flight] } } as never);
    const issued = await sabre.tickets.fulfill(fulfillRequest(confirmationId));
    expect(issued.tickets[0]!.payment?.total).toBe(total);
  });
});

describe('Bargain Finder Max y Revalidate en el fake', () => {
  it('con MaxStopsQuantity 0 solo hay directos, en orden de precio', async () => {
    const { sabre } = client();
    const found = await sabre.air.bargainFinderMax(oneWay(0));
    expect(found.itineraryGroups[0]!.itineraries.map((i) => i.pricingInformation[0]!.fare.totalFare?.totalPrice)).toEqual([100, 110]);
  });

  it('revalida vuelos que no son del fake, con los cambios de fecha', async () => {
    const { sabre } = client();
    const search = oneWay();
    const flight = (number: number, from: string, to: string, departure: string, arrival: string) => ({
      Type: 'A',
      Number: number,
      DepartureDateTime: departure,
      ArrivalDateTime: arrival,
      ClassOfService: 'M',
      OriginLocation: { LocationCode: from },
      DestinationLocation: { LocationCode: to },
      Airline: { Marketing: 'YY', Operating: 'WW' },
    });
    search.OTA_AirLowFareSearchRQ.OriginDestinationInformation[0]!.TPA_Extensions = {
      Flight: [flight(7, 'AAA', 'CCC', '2026-05-10T22:00:00', '2026-05-11T06:00:00'), flight(8, 'CCC', 'BBB', '2026-05-11T09:00:00', '2026-05-11T08:30:00')],
    };
    const revalidated = await sabre.air.revalidateItinerary(search);
    const group = revalidated.itineraryGroups[0]!;
    const itinerary = group.itineraries[0]!;
    expect(itinerary.legs[0]!.schedules).toMatchObject([
      { arrival: { dateAdjustment: 1 }, carrier: { marketing: 'YY', operating: 'WW' } },
      { departureDateAdjustment: 1 },
    ]);
    expect(itinerary.legs[0]!.schedules[1]).not.toHaveProperty('elapsedTime');
    expect(buildRevalidateItineraryRequest({ search, group, itinerary }).OTA_AirLowFareSearchRQ.OriginDestinationInformation[0]!.TPA_Extensions).toEqual(
      search.OTA_AirLowFareSearchRQ.OriginDestinationInformation[0]!.TPA_Extensions,
    );
  });

  it('un request que el fake no puede leer da NOT_SIMULATED con el motivo', async () => {
    const { sabre } = client();
    const empty = oneWay();
    empty.OTA_AirLowFareSearchRQ.OriginDestinationInformation = [];
    await expect(sabre.air.bargainFinderMax(empty)).rejects.toMatchObject({ status: 400, code: 'NOT_SIMULATED' });
    const noDate = oneWay();
    noDate.OTA_AirLowFareSearchRQ.OriginDestinationInformation[0]!.DepartureDateTime = '2026-05-10';
    await expect(sabre.air.bargainFinderMax(noDate)).rejects.toThrow('DepartureDateTime (YYYY-MM-DDTHH:MM:SS)');
    await expect(sabre.air.revalidateItinerary(oneWay())).rejects.toThrow('TPA_Extensions.Flight[]');
  });
});

describe('Get Seats en el fake', () => {
  const segment = {
    id: 'S1',
    bookingAirlineCode: 'XX',
    bookingFlightNumber: 101,
    departureAirportCode: 'AAA',
    arrivalAirportCode: 'BBB',
    departureDate: '2026-05-10',
    bookingClassCode: 'Y',
  };
  const payload = {
    returnSeatMapsOnlyForSegmentRefs: ['S2'],
    segments: [segment, { ...segment, id: 'S2', bookingFlightNumber: 111 }],
    passengers: [{ id: 'P1' }],
  };

  it('trae asientos libres, ocupados, con precio y de solo consulta, solo de los segmentos pedidos', async () => {
    const { sabre } = client();
    const seats = await sabre.air.getSeats({ ...payload, currencyCode: 'MXN' });
    expect(seats.response.seatMaps.map((map) => map.segmentRef)).toEqual(['S2']);
    expect(seat(seats, '10B')?.occupationStatusCode).toBe('O');
    expect(seat(seats, '11A')).toEqual({ number: '11A', column: 'A', occupationStatusCode: 'F' });
    expect(seat(seats, '11C')?.displayOnlyItemRefIds).toEqual([seats.response.displayOnlyItems![0]!.id]);
    const item = seats.response.offerItems.find(({ id }) => seat(seats, '10A')?.offerItemRefIds?.includes(id));
    expect(item).toMatchObject({ segmentRefs: ['S2'], passengerRefs: ['P1'] });
    expect(seats.response.priceDefinitions?.find(({ id }) => id === item?.priceDefinitionRef)).toMatchObject({
      currencyCode: 'MXN',
      totalPrice: { amount: '35.00' },
    });
  });

  it('por pnrLocator: filtra por itemId, y el PNR que no existe da el 502 de CERT', async () => {
    const { sabre } = client();
    const flight = { airlineCode: 'XX', fromAirportCode: 'AAA', toAirportCode: 'BBB', departureTime: '08:00', bookingClass: 'Y', flightStatusCode: 'NN' };
    const flights = [
      { ...flight, flightNumber: 101, departureDate: '2026-05-10' },
      { ...flight, flightNumber: 111, departureDate: '2026-05-17' },
    ];
    const { confirmationId } = await sabre.booking.create({ flightDetails: { flights } } as never);
    const seats = await sabre.air.getSeats({ pnrLocator: confirmationId, returnSeatMapsOnlyForSegmentIds: ['2'] });
    expect(seats.response.seatMaps.map((map) => map.segmentRef)).toEqual(['segment_ancs_2']);
    await expect(sabre.air.getSeats({ pnrLocator: 'ZZZZZZ' })).rejects.toMatchObject({ status: 502, code: 'DOWNLINE_ERROR' });
  });

  it('sin ruta o con un id desconocido da NOT_SIMULATED', async () => {
    const { sabre } = client({ bookings: { ABCDEF: {}, ABCDEG: { flights: 0 } } });
    await expect(sabre.air.getSeats({ pnrLocator: 'ABCDEF' })).rejects.toThrow('a seeded booking has no route');
    await expect(sabre.air.getSeats({ pnrLocator: 'ABCDEG' })).rejects.toThrow('no flights left');
    await expect(sabre.air.getSeats({ ...payload, returnSeatMapsOnlyForSegmentRefs: ['S9'] })).rejects.toMatchObject({ code: 'NOT_SIMULATED' });
    await expect(sabre.air.getSeats({ ...payload, segments: [] })).rejects.toThrow('Get Seats needs segments');
  });
});

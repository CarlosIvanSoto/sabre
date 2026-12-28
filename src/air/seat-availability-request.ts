// Armado de `SeatAvailabilityByPayloadRq` de Get Seats desde un itinerario de BFM/Revalidate.
// El mapeo está inferido: ver la tabla "Armado del request desde el itinerario revalidado" en
// ADR-017.
import { definedOnly } from '../config.js';
import type { SeatAvailabilityByPayloadRq, SeatFareComponent, SeatPassengerPayloadRq, SeatSegmentPayloadRq } from './get-seats.js';
import type { FareComponent, Itinerary, ItineraryGroup } from './grouped-itinerary.js';
import { itineraryFlights } from './itinerary-flights.js';

export interface SeatAvailabilityRequestSource {
  /** Group of the itinerary: provides the date of each leg. */
  group: ItineraryGroup;
  /** Chosen itinerary, ideally the one returned by Revalidate Itinerary. */
  itinerary: Itinerary;
  /**
   * Numbers of the flights to get maps for, starting at 1, like `segmentIndex` of
   * `buildBookingFlightDetails` (`1` is `S1`). Default: all of them.
   */
  segments?: number[];
  /** ISO 4217 for the seat prices. If missing, Sabre chooses it. */
  currencyCode?: string;
}

/**
 * Builds the by-payload request of `sabre.air.getSeats` for an itinerary already revalidated.
 *
 * - `segments[]`: one segment per flight, in itinerary order, with `id` `S1`, `S2`, … (`IdType` has
 *   to start with a letter). Flight, dates and class follow the same rules as
 *   `buildBookingFlightDetails`; times in `HH:MM`. If the operating carrier or its flight number
 *   differs from the marketing one, they go in `operatingAirlineCode` / `operatingFlightNumber`.
 * - `fareComponents[]`: one per fare component (`FC` + its `id` in BFM), with `fareBasis`,
 *   `governingCarrier` and `fareDetail`. `brandCode` is not sent: the itinerary does not have it.
 * - `passengers[]`: `P1`, `P2`, … in the order of `passengerInfoList`, repeated according to
 *   `passengerNumber`. They match `travelerIndex` of Create Booking if `travelers[]` is in the same
 *   order. `fareSegmentAssociation` links each segment to its fare component.
 */
export function buildSeatAvailabilityRequest(source: SeatAvailabilityRequestSource): SeatAvailabilityByPayloadRq {
  const { group, itinerary, segments: only, currencyCode } = source;
  const flights = itineraryFlights(group, itinerary);

  const segments = flights.map(({ schedule, departureDate, arrivalDate, bookingCode }, i): SeatSegmentPayloadRq => {
    const { carrier } = schedule;
    const operating =
      carrier.operating !== undefined &&
      (carrier.operating !== carrier.marketing ||
        (carrier.operatingFlightNumber !== undefined && carrier.operatingFlightNumber !== carrier.marketingFlightNumber));
    return {
      id: segmentId(i),
      bookingAirlineCode: carrier.marketing,
      bookingFlightNumber: carrier.marketingFlightNumber,
      departureAirportCode: schedule.departure.airport,
      arrivalAirportCode: schedule.arrival.airport,
      departureDate,
      departureTime: schedule.departure.time.slice(0, 5),
      arrivalDate,
      arrivalTime: schedule.arrival.time.slice(0, 5),
      bookingClassCode: bookingCode,
      ...(operating ? { operatingAirlineCode: carrier.operating! } : {}),
      ...(operating && carrier.operatingFlightNumber !== undefined ? { operatingFlightNumber: carrier.operatingFlightNumber } : {}),
    };
  });

  const fare = itinerary.pricingInformation[0]?.fare;
  if (fare === undefined) {
    throw new TypeError('sabre-client: the itinerary has no pricingInformation');
  }
  const fareComponents = new Map<string, SeatFareComponent>();
  const passengers: SeatPassengerPayloadRq[] = [];
  for (const { passengerInfo } of fare.passengerInfoList) {
    const fareSegmentAssociation: NonNullable<SeatPassengerPayloadRq['fareSegmentAssociation']> = [];
    let next = 0;
    for (const component of passengerInfo.fareComponents ?? []) {
      const fareComponentId = `FC${component.id}`;
      if (!fareComponents.has(fareComponentId)) fareComponents.set(fareComponentId, fareComponent(fareComponentId, component));
      for (const { segment } of component.segments ?? []) {
        const flight = segments[next];
        if (flight === undefined) break;
        if (flight.cabinCode === undefined && segment.cabinCode !== undefined) flight.cabinCode = segment.cabinCode;
        fareSegmentAssociation.push({ segmentRef: flight.id, fareComponentRef: fareComponentId });
        next++;
      }
    }
    for (let n = 0; n < (passengerInfo.passengerNumber ?? 1); n++) {
      passengers.push({
        id: `P${passengers.length + 1}`,
        passengerType: passengerInfo.passengerType,
        ...(fareSegmentAssociation.length === 0 ? {} : { fareSegmentAssociation }),
      });
    }
  }

  const refs = (only ?? segments.map((_s, i) => i + 1)).map((n) => {
    if (!Number.isInteger(n) || n < 1 || n > segments.length) {
      throw new TypeError(`sabre-client: segments asks for flight ${n}, and there are ${segments.length} (starting at 1)`);
    }
    return segmentId(n - 1);
  });
  if (refs.length === 0) {
    throw new TypeError('sabre-client: segments cannot be empty');
  }

  return {
    returnSeatMapsOnlyForSegmentRefs: refs,
    segments,
    passengers,
    ...(fareComponents.size === 0 ? {} : { fareComponents: [...fareComponents.values()] }),
    ...(currencyCode === undefined ? {} : { currencyCode }),
  };
}

function segmentId(index: number): string {
  return `S${index + 1}`;
}

function fareComponent(fareComponentId: string, component: FareComponent): SeatFareComponent {
  const { fareBasisCode, governingCarrier, fareType, fareTariff, fareRule, fareTypeBitmap } = component;
  const fareDetail = definedOnly({ fareType, fareTariff, fareRule, fareTypeBitmap });
  return {
    fareComponentId,
    fareBasis: fareBasisCode,
    ...(governingCarrier === undefined ? {} : { governingCarrier }),
    ...(Object.keys(fareDetail).length === 0 ? {} : { fareDetail }),
  };
}

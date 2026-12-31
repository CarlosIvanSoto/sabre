// Familias sin tarifa: entradas de `pricingInformation[]` con `soldOut` y sin `fare` (#350).
import { describe, expect, it, vi } from 'vitest';
import { denormalizeGroupedItineraryResponse, type RawGroupedItineraryResponse, type RawPricingInformation } from '../src/air/grouped-itinerary.js';
import {
  type BargainFinderMaxRequest,
  buildBookingFlightDetails,
  buildSeatAvailabilityRequest,
  buildRevalidateItineraryRequest,
  type PricingInformation,
  Sabre,
} from '../src/index.js';
import ok from './fixtures/bargain-finder-max.sandbox-ok.json';
import soldOut from './fixtures/bargain-finder-max.synthetic-sold-out.json';
import { config, json } from './helpers.js';

const search = soldOut.request as unknown as BargainFinderMaxRequest;
const raw = soldOut.response.body.groupedItineraryResponse as unknown as RawGroupedItineraryResponse;

function shop(body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) =>
    String(input).includes('/auth/token') ? json(200, { access_token: 'T1', expires_in: 604800, token_type: 'bearer' }) : json(200, body),
  );
  return new Sabre(config({ fetch })).air.bargainFinderMax(search);
}

/** La respuesta de la fixture con otras cotizaciones en el primer itinerario. */
function withPricing(pricingInformation: RawPricingInformation[]): RawGroupedItineraryResponse {
  const [group] = raw.itineraryGroups!;
  const [first, ...others] = group!.itineraries;
  return { ...raw, itineraryGroups: [{ ...group!, itineraries: [{ ...first!, pricingInformation }, ...others] }] };
}

describe('Bargain Finder Max con una familia sin tarifa', () => {
  it('devuelve todos los itinerarios y sus tarifas con precio', async () => {
    const result = await shop(soldOut.response.body);
    const { itineraries } = result.itineraryGroups[0]!;

    expect(itineraries).toHaveLength(2);
    expect(itineraries.map((itinerary) => itinerary.pricingInformation.length)).toEqual([2, 1]);
    for (const { fare } of itineraries.flatMap((itinerary) => itinerary.pricingInformation)) {
      expect(fare.totalFare?.totalPrice).toBeGreaterThan(0);
    }
    expect(JSON.stringify(result)).not.toContain('"ref"');
  });

  it('unpricedInformation dice qué familia no tuvo tarifa, con sus tramos resueltos', async () => {
    const [first, second] = (await shop(soldOut.response.body)).itineraryGroups[0]!.itineraries;
    const family = { status: 'F', brandCode: 'BL', brandDescription: 'LIGHT', soldOutSchedules: [] };

    expect(first!.unpricedInformation).toEqual([
      {
        pricingSubsource: 'SPMIP',
        distributionModel: 'ATPCO',
        soldOut: { status: 'F', soldOutLegs: first!.legs.map((leg) => ({ ...leg, ...family })) },
      },
    ]);
    expect(second).not.toHaveProperty('unpricedInformation');
  });

  it('una respuesta sin soldOut no trae unpricedInformation', async () => {
    const { itineraries } = (await shop(ok.response.body)).itineraryGroups[0]!;
    expect(itineraries).toHaveLength(40);
    for (const itinerary of itineraries) {
      expect(itinerary).not.toHaveProperty('unpricedInformation');
      expect(itinerary.pricingInformation).toHaveLength(1);
    }
  });

  it('los helpers usan la primera cotización con tarifa, aunque Sabre mande antes una sin ella', () => {
    const [priced, unpriced] = raw.itineraryGroups![0]!.itineraries[0]!.pricingInformation as [RawPricingInformation, RawPricingInformation];
    const sourceOf = (pricing: RawPricingInformation[]) => {
      const group = denormalizeGroupedItineraryResponse(withPricing(pricing), 'bargainFinderMax').itineraryGroups[0]!;
      return { search, group, itinerary: group.itineraries[0]! };
    };
    const expected = sourceOf([priced]);
    const source = sourceOf([unpriced, priced]);

    expect(source.itinerary.unpricedInformation).toHaveLength(1);
    expect(buildRevalidateItineraryRequest(source)).toEqual(buildRevalidateItineraryRequest(expected));
    expect(buildBookingFlightDetails(source)).toEqual(buildBookingFlightDetails(expected));
    expect(buildSeatAvailabilityRequest(source)).toEqual(buildSeatAvailabilityRequest(expected));
  });

  it('si ninguna familia tiene tarifa, pricingInformation queda vacío y los helpers lo dicen', () => {
    const unpriced = raw.itineraryGroups![0]!.itineraries[0]!.pricingInformation[1]!;
    const group = denormalizeGroupedItineraryResponse(withPricing([unpriced]), 'bargainFinderMax').itineraryGroups[0]!;
    const source = { search, group, itinerary: group.itineraries[0]! };

    expect(source.itinerary.pricingInformation).toEqual([]);
    expect(source.itinerary.unpricedInformation).toHaveLength(1);
    for (const build of [() => buildRevalidateItineraryRequest(source), () => buildBookingFlightDetails(source), () => buildSeatAvailabilityRequest(source)]) {
      expect(build).toThrow(new TypeError('sabre-client: the itinerary has no pricingInformation'));
    }
  });

  it('resuelve soldOutSchedules (forma del spec) y acepta una entrada sin fare ni soldOut', () => {
    const [schedule] = raw.scheduleDescs!;
    const [leg] = raw.legDescs!;
    const pricing: RawPricingInformation[] = [
      { soldOut: { soldOutLegs: [{ ref: leg!.id, soldOutSchedules: [{ ref: schedule!.id, status: 'O', code: 'BL', brandName: 'LIGHT' }] }] } },
      { distributionModel: 'ATPCO' },
      { soldOut: { status: 'A' } },
    ];
    const itinerary = denormalizeGroupedItineraryResponse(withPricing(pricing), 'bargainFinderMax').itineraryGroups[0]!.itineraries[0]!;

    expect(itinerary.unpricedInformation![0]!.soldOut!.soldOutLegs![0]!.soldOutSchedules).toEqual([
      { ...schedule, status: 'O', code: 'BL', brandName: 'LIGHT' },
    ]);
    expect(itinerary.unpricedInformation!.slice(1)).toEqual([{ distributionModel: 'ATPCO' }, { soldOut: { status: 'A' } }]);
  });

  it('en los tipos, fare sigue siendo obligatorio en pricingInformation', () => {
    const total = (pricing: PricingInformation): number | undefined => pricing.fare.totalFare?.totalPrice;
    expect(total({ fare: { passengerInfoList: [], totalFare: { totalPrice: 1, currency: 'USD' } } })).toBe(1);
  });
});

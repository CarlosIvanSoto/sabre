// Familias sin tarifa: entradas de `pricingInformation[]` con `soldOut` y sin `fare` (#350).
import { describe, expect, it, vi } from 'vitest';
import { denormalizeGroupedItineraryResponse, type RawGroupedItineraryResponse, type RawPricingInformation } from '../src/air/grouped-itinerary.js';
import {
  type BargainFinderMaxRequest,
  buildBookingFlightDetails,
  buildSeatAvailabilityRequest,
  buildRevalidateItineraryRequest,
  type PricingInformation,
  type RevalidateItineraryRequest,
  Sabre,
  SabreError,
} from '../src/index.js';
import ok from './fixtures/bargain-finder-max.sandbox-ok.json';
import soldOut from './fixtures/bargain-finder-max.synthetic-sold-out.json';
import bfmExample from './fixtures/bargain-finder-max.wiki-example.json';
import golden from './fixtures/grouped-itinerary.golden-0.11.0.json';
import revalidateConnection from './fixtures/revalidate-itinerary.sandbox-connection.json';
import revalidateDirect from './fixtures/revalidate-itinerary.sandbox-direct.json';
import revalidateExample from './fixtures/revalidate-itinerary.wiki-example.json';
import { config, json } from './helpers.js';

const search = soldOut.request as unknown as BargainFinderMaxRequest;
const raw = soldOut.response.body.groupedItineraryResponse as unknown as RawGroupedItineraryResponse;

function sabre(body: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) =>
    String(input).includes('/auth/token') ? json(200, { access_token: 'T1', expires_in: 604800, token_type: 'bearer' }) : json(200, body),
  );
  return new Sabre(config({ fetch }));
}

const shop = (body: unknown) => sabre(body).air.bargainFinderMax(search);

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

  it('un ref sin descriptor dentro de soldOut no pierde las tarifas: conserva la familia y lo que sí llegó', () => {
    const { itineraries } = raw.itineraryGroups![0]!;
    const [priced] = itineraries[0]!.pricingInformation;
    const [schedule] = raw.scheduleDescs!;
    const family = { status: 'F', brandCode: 'BL', brandDescription: 'LIGHT' };
    const response = withPricing([
      priced!,
      { soldOut: { status: 'F', soldOutLegs: [{ ref: 999, ...family, soldOutSchedules: [{ ref: 998, status: 'F' }, { ref: schedule!.id }] }] } },
      { soldOut: { soldOutLegs: [{ ref: 900, ...family }] } },
    ]);
    // El tramo 900 sí está descrito, pero uno de sus vuelos no.
    const legDescs = [...raw.legDescs!, { id: 900, elapsedTime: 60, schedules: [{ ref: schedule!.id }, { ref: 998 }] }];
    const result = denormalizeGroupedItineraryResponse({ ...response, legDescs }, 'bargainFinderMax').itineraryGroups[0]!.itineraries;

    expect(result).toHaveLength(2);
    expect(result[0]!.pricingInformation[0]!.fare.totalFare?.totalPrice).toBeGreaterThan(0);
    expect(result[0]!.unpricedInformation).toEqual([
      { soldOut: { status: 'F', soldOutLegs: [{ id: 999, ...family, soldOutSchedules: [{ id: 998, status: 'F' }, schedule] }] } },
      { soldOut: { soldOutLegs: [{ id: 900, elapsedTime: 60, ...family }] } },
    ]);
  });

  it('un ref sin descriptor fuera de soldOut sigue lanzando SabreError, aunque haya una familia sin tarifa', () => {
    const legDescs = raw.legDescs!.filter(({ id }) => id !== raw.itineraryGroups![0]!.itineraries[0]!.legs[0]!.ref);
    const act = () => denormalizeGroupedItineraryResponse({ ...raw, legDescs }, 'bargainFinderMax');
    expect(act).toThrow(SabreError);
    expect(act).toThrow('has no descriptor in legDescs');
  });

  it('air.revalidateItinerary también separa las entradas sin tarifa', async () => {
    const request = revalidateDirect.request as unknown as RevalidateItineraryRequest;
    const body = structuredClone(revalidateDirect.response.body) as unknown as { groupedItineraryResponse: RawGroupedItineraryResponse };
    const before = await sabre(body).air.revalidateItinerary(request);
    const itinerary = body.groupedItineraryResponse.itineraryGroups![0]!.itineraries[0]!;
    const family = { status: 'F', brandCode: 'BL', brandDescription: 'LIGHT' };
    itinerary.pricingInformation.push({ soldOut: { status: 'F', soldOutLegs: [{ ...itinerary.legs[0]!, ...family }] } });
    const after = await sabre(body).air.revalidateItinerary(request);

    const [expected] = before.itineraryGroups[0]!.itineraries;
    expect(after.itineraryGroups[0]!.itineraries).toEqual([
      { ...expected, unpricedInformation: [{ soldOut: { status: 'F', soldOutLegs: [{ ...expected!.legs[0], ...family }] } }] },
    ]);
  });

  // Salidas grabadas con el código de la 0.11.0 (`3204ae3`), anterior a este cambio.
  it.each([
    ['bargain-finder-max.wiki-example', bfmExample],
    ['bargain-finder-max.sandbox-ok', ok.response.body],
    ['revalidate-itinerary.wiki-example', revalidateExample],
    ['revalidate-itinerary.sandbox-direct', revalidateDirect.response.body],
    ['revalidate-itinerary.sandbox-connection', revalidateConnection.response.body],
  ] as const)('sin soldOut, la salida completa es la misma que en la 0.11.0 (%s)', (name, body) => {
    const response = (body as unknown as { groupedItineraryResponse: RawGroupedItineraryResponse }).groupedItineraryResponse;
    expect(denormalizeGroupedItineraryResponse(response, 'bargainFinderMax')).toStrictEqual(golden.outputs[name]);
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

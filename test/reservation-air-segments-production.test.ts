// confirmAirSegments y removeAirSegments contra las tres grabaciones de producción de U.6 (#272,
// ADR-034), ya anonimizadas: cada una trae el GetReservationRS previo, el UpdateReservationRS y la
// respuesta de Get Booking posterior, con los requests que salieron y el resultado que dio el SDK.
// Las fechas y los números de vuelo son ficticios.
import { describe, expect, it } from 'vitest';
import tkToHk from './fixtures/update-reservation.production-confirm-af-tk.json';
import flownTk from './fixtures/update-reservation.production-confirm-volado.json';
import removeUn from './fixtures/update-reservation.production-remove.json';
import { mockFetch } from './helpers.js';
import { legacyClient, sentBody, sentTag, sessionOpened, xml } from './soap-helpers.js';

interface Fixture {
  locator: string;
  segmentIds: string[];
  results: unknown[];
  requests: { body: string }[];
  responses: { status: number; body: string }[];
}

const bodyOf = (entries: { body: string }[], index: number) => {
  const found = entries[index];
  if (found === undefined) throw new Error(`la fixture no tiene la entrada ${index}`);
  return found.body;
};

/** El elemento `root` completo, hasta su cierre. */
const payloadOf = (envelope: string, root: string) => new RegExp(`<${root}\\b[\\s\\S]*?</${root}>`).exec(envelope)?.[0];
const receivedFromOf = (fixture: Fixture) => /<ReceivedFrom><Name>([^<]+)</.exec(bodyOf(fixture.requests, 1))?.[1] ?? '';

/** Los ids de los SSR `TKNE` de cada segmento aéreo del sobre, por id de segmento. */
const tkneBySegment = (body: string) =>
  Object.fromEntries(
    [...body.matchAll(/<stl19:Segment sequence="\d+" id="(\d+)">([\s\S]*?)<\/stl19:Segment>/g)].map((segment) => [
      segment[1],
      [...(segment[2] ?? '').matchAll(/<stl19:GenericSpecialRequest id="(\d+)"[^>]*><stl19:Code>TKNE</g)].map((ssr) => ssr[1]),
    ]),
  );

async function replay(fixture: Fixture) {
  const fetch = mockFetch(sessionOpened(), xml(200, bodyOf(fixture.responses, 0)), xml(200, bodyOf(fixture.responses, 1)));
  const { client } = legacyClient(fetch);
  const session = await client.openSession();
  return { fetch, session };
}

/** Lo que salió a Sabre es lo que se mandó al grabar: la lectura y el Update, sin nada más. */
function expectRecordedRequests(fetch: ReturnType<typeof mockFetch>, fixture: Fixture) {
  expect(fetch.mock.calls.slice(1).map((_call, index) => sentTag(sentBody(fetch, index + 1), 'eb:Action'))).toEqual([
    'GetReservationRQ',
    'UpdateReservationRQ',
  ]);
  for (const [index, root] of [
    [0, 'GetReservationRQ'],
    [1, 'UpdateReservationRQ'],
  ] as const) {
    expect(payloadOf(sentBody(fetch, index + 1), root)).toBe(payloadOf(bodyOf(fixture.requests, index), root));
  }
}

/**
 * El resultado que dio el SDK en producción. Sin `warnings`: la grabación guarda el texto de esa versión del SDK, y cada
 * test los compara aparte.
 */
const recorded = (fixture: Fixture) => {
  const { step: _step, ok: _ok, warnings: _warnings, ...result } = fixture.results[0] as Record<string, unknown>;
  return result;
};

describe('producción: confirmAirSegments, TK a HK', () => {
  it('manda CONFIRM-ALL y solo el segmento TK pasa a HK', async () => {
    const { fetch, session } = await replay(tkToHk);
    const result = await session.reservation.confirmAirSegments({
      locator: tkToHk.locator,
      receivedFrom: receivedFromOf(tkToHk),
      expectedSegmentIds: tkToHk.segmentIds,
    });

    expectRecordedRequests(fetch, tkToHk);
    expect(result).toMatchObject(recorded(tkToHk));
    expect(result.status).toBe('confirmed');
    expect(result.changed).toEqual(['102']);
    expect(result.warnings).toEqual([]);
    expect(result.segments.find((segment) => segment.id === '102')).toMatchObject({ previousStatus: 'TK', status: 'HK' });
    expect(result.segments.filter((segment) => segment.previousStatus !== segment.status).map((segment) => segment.id)).toEqual(['102']);
    // Los SSR TKNE de los vuelos no se mueven.
    expect(tkneBySegment(bodyOf(tkToHk.responses, 1))).toEqual(tkneBySegment(bodyOf(tkToHk.responses, 0)));
  });
});

describe('producción: removeAirSegments, baja de tres UN', () => {
  const [before, after] = [bodyOf(removeUn.responses, 0), bodyOf(removeUn.responses, 1)];

  it('manda un ProductUpdate op="D" por segmento y quedan los dos TK, renumerados', async () => {
    const { fetch, session } = await replay(removeUn);
    const result = await session.reservation.removeAirSegments({
      locator: removeUn.locator,
      receivedFrom: receivedFromOf(removeUn),
      segmentIds: removeUn.segmentIds,
    });

    expectRecordedRequests(fetch, removeUn);
    expect(result).toMatchObject(recorded(removeUn));
    expect(result.status).toBe('removed');
    expect(result.changed).toEqual(['95', '130', '97']);
    expect(result.warnings).toEqual([]);
    expect(result.segments.map((segment) => [segment.id, segment.sequence, segment.status])).toEqual([
      ['135', 1, 'TK'],
      ['131', 2, 'TK'],
    ]);
  });

  it('con los UN se van sus SSR TKNE y sus TicketingRequest; el boleto sigue', () => {
    // Antes: dos de los tres UN (95 y 97) traen un SSR TKNE; los TK no tienen uno propio.
    expect(tkneBySegment(before)).toEqual({ '95': ['117'], '130': [], '135': [], '97': ['118'], '131': [] });
    // Después no queda ninguno, ni en los vuelos ni en el resto del PNR.
    expect(tkneBySegment(after)).toEqual({ '135': [], '131': [] });
    expect(after).not.toContain('TKNE');
    expect(before).toContain('TicketingRequest');
    expect(after).not.toContain('TicketingRequest');
    expect(after).toContain('<stl19:TicketingInfo');

    // Get Booking, después: el boleto sigue asociado a los dos vuelos que quedan.
    const booking = JSON.parse(bodyOf(removeUn.responses, 2)) as {
      flights: { itemId: string }[];
      flightTickets: { flightCoupons?: { itemId: string }[] }[];
    };
    expect(booking.flights.map((flight) => flight.itemId)).toEqual(['135', '131']);
    expect(booking.flightTickets[0]?.flightCoupons?.map((coupon) => coupon.itemId)).toEqual(['135', '131']);
  });
});

describe('producción: confirmAirSegments sobre un TK ya volado', () => {
  it('Sabre responde Success, el segmento sigue en TK y sale NOT_APPLIED', async () => {
    const { fetch, session } = await replay(flownTk);
    const result = await session.reservation.confirmAirSegments({
      locator: flownTk.locator,
      receivedFrom: receivedFromOf(flownTk),
      expectedSegmentIds: flownTk.segmentIds,
    });

    expectRecordedRequests(fetch, flownTk);
    expect(result).toMatchObject(recorded(flownTk));
    expect(result.status).toBe('confirmed');
    expect(result.changed).toEqual([]);
    expect(result.warnings).toEqual([{ code: 'NOT_APPLIED', message: expect.stringContaining('34 (TK) did not end up in HK'), segmentIds: ['34'] }]);
    expect(result.segments).toEqual([expect.objectContaining({ id: '34', previousStatus: 'TK', status: 'TK' })]);
  });
});

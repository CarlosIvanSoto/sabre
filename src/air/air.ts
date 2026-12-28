// Módulo de dominio `sabre.air`. Ver ADR-004.
import type { RestTransport } from '../http/rest-transport.js';
import { bargainFinderMax, type BargainFinderMaxRequest, type BargainFinderMaxResponse, type RequestOptions } from './bargain-finder-max.js';
import { getSeats, type GetSeatsRequest, type GetSeatsResponse } from './get-seats.js';
import { revalidateItinerary, type RevalidateItineraryRequest, type RevalidateItineraryResponse } from './revalidate-itinerary.js';

export class Air {
  readonly #transport: RestTransport;

  /** @internal Lo construye el cliente `Sabre`. */
  constructor(transport: RestTransport) {
    this.#transport = transport;
  }

  /**
   * Bargain Finder Max v5: searches for the lowest-priced itineraries. Returns the
   * `groupedItineraryResponse` with its references already resolved.
   */
  bargainFinderMax(request: BargainFinderMaxRequest, options?: RequestOptions): Promise<BargainFinderMaxResponse> {
    return bargainFinderMax(this.#transport, request, options);
  }

  /**
   * Revalidate Itinerary v5: revalidates the availability and price of an itinerary already chosen,
   * without holding inventory. Build the request with `buildRevalidateItineraryRequest`.
   */
  revalidateItinerary(request: RevalidateItineraryRequest, options?: RequestOptions): Promise<RevalidateItineraryResponse> {
    return revalidateItinerary(this.#transport, request, options);
  }

  /**
   * Get Seats v3: seat map with availability and price. Without `pnrLocator` it goes to
   * `byReservationPayload`, built with `buildSeatAvailabilityRequest`; with `pnrLocator`, to
   * `byPnrLocator`. An empty `pnrLocator`, or one mixed with `segments`, `passengers` or
   * `returnSeatMapsOnlyForSegmentRefs`, throws `TypeError` without calling the network.
   */
  getSeats(request: GetSeatsRequest, options?: RequestOptions): Promise<GetSeatsResponse> {
    return getSeats(this.#transport, request, options);
  }
}

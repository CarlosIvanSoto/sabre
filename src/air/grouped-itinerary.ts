// Modelo `groupedItineraryResponse` compartido por Bargain Finder Max y Revalidate Itinerary,
// y su desnormalizador: resuelve cada `ref` al objeto completo antes de exponerlo.
// Ver sabre-wiki/wiki/concepts/modelo-de-itinerario.md.
//
// Sin schema formal: los campos salen de los ejemplos de BFM y Revalidate del wiki. Los que
// solo aparecieron en uno de los dos van como opcionales.
import { SabreError } from '../errors/index.js';

// ---------------------------------------------------------------------------
// Descriptores compartidos (arrays planos indexados por `id`)
// ---------------------------------------------------------------------------

export interface ScheduleEndpoint {
  airport: string;
  city?: string;
  /** Seen in sandbox for US airports. */
  state?: string;
  country?: string;
  /** Local time with offset, e.g. `17:10:00+02:00`. */
  time: string;
  terminal?: string;
  /** Days added to the departure date of the flight. Seen in sandbox (`arrival`). */
  dateAdjustment?: number;
}

export interface ScheduleEquipment {
  code: string;
  typeForFirstLeg?: string;
  typeForLastLeg?: string;
}

export interface ScheduleCarrier {
  marketing: string;
  marketingFlightNumber: number;
  operating?: string;
  operatingFlightNumber?: number;
  alliances?: string;
  equipment?: ScheduleEquipment;
  /**
   * Name of the operator in a codeshare, as is (e.g. `"/AVIANCA"`). It is not in the spec. Observed
   * in BFM and Revalidate in CERT, also when `operating` and `operatingFlightNumber` match the
   * marketing carrier (AM101 TRC→MEX, operated by `"AEROLITORAL DBA AEROMEXICO CONNECT"`,
   * 2026-11-05).
   */
  codeShared?: string;
}

/** Operated flight/segment (`scheduleDescs[]`). */
export interface ScheduleDesc {
  id: number;
  /** Seen in sandbox, e.g. `"7"`; meaning not confirmed. */
  dotRating?: string;
  frequency?: string;
  stopCount?: number;
  eTicketable?: boolean;
  totalMilesFlown?: number;
  /** Minutes. */
  elapsedTime?: number;
  departure: ScheduleEndpoint;
  arrival: ScheduleEndpoint;
  carrier: ScheduleCarrier;
}

/** Logical leg (`legDescs[]`): groups schedules by `ref`. */
export interface LegDesc {
  id: number;
  /** Minutes. */
  elapsedTime?: number;
  schedules: LegScheduleRef[];
}

/**
 * Schedule within a leg. `departureDateAdjustment`: days added to the date of the leg for the
 * departure of this flight (connection on the next day). Seen in sandbox, not documented in Sabre's
 * examples.
 */
export interface LegScheduleRef extends DescriptorRef {
  departureDateAdjustment?: number;
}

/** Individual tax (`taxDescs[]`). */
export interface TaxDesc {
  id: number;
  code: string;
  amount: number;
  currency: string;
  description?: string;
  publishedAmount?: number;
  publishedCurrency?: string;
  station?: string;
  country?: string;
  /** Seen in sandbox. */
  taxReissue?: { refundable?: boolean };
}

/** Summary of taxes by code (`taxSummaryDescs[]`). Same shape as `TaxDesc`. */
export type TaxSummaryDesc = TaxDesc;

/** Additional charge (`obFeeDescs[]`). Exact meaning of "OB" not confirmed. */
export interface ObFeeDesc {
  id: number;
  amount: number;
  currency: string;
}

export interface FareComponentDescSegment {
  segment: {
    stopover?: boolean;
  };
}

/** Fare component (`fareComponentDescs[]`). */
export interface FareComponentDesc {
  id: number;
  governingCarrier?: string;
  fareAmount?: number;
  fareCurrency?: string;
  fareBasisCode: string;
  farePassengerType?: string;
  publishedFareAmount?: number;
  publishedFareCurrency?: string;
  /** `FROM` / `TO`. */
  directionality?: string;
  applicablePricingCategories?: string;
  vendorCode?: string;
  fareTypeBitmap?: string;
  fareType?: string;
  fareTariff?: string;
  fareRule?: string;
  cabinCode?: string;
  segments?: FareComponentDescSegment[];
  // Vistos solo en Revalidate Itinerary.
  ticketDesignator?: string;
  mileageSurcharge?: number;
  mileage?: boolean;
  oneWayFare?: boolean;
  negotiatedFare?: boolean;
  privateFare?: boolean;
  notValidAfter?: string;
  /** Different from `directionality`; meaning not confirmed. */
  direction?: string;
}

/** Validating carrier (`validatingCarrierDescs[]`). */
export interface ValidatingCarrierDesc {
  id: number;
  settlementMethod?: string;
  newVcxProcess?: boolean;
  default?: { code: string };
}

/** Baggage allowance (`baggageAllowanceDescs[]`). */
export interface BaggageAllowanceDesc {
  id: number;
  pieceCount?: number;
}

// ---------------------------------------------------------------------------
// Piezas que no llevan referencias
// ---------------------------------------------------------------------------

/** Reference to a descriptor by its `id`. */
export interface DescriptorRef {
  ref: number;
}

export interface ItineraryMessage {
  severity: string;
  type: string;
  code: string;
  text: string;
}

export interface LegDescription {
  departureDate: string;
  departureLocation: string;
  arrivalLocation: string;
}

export interface CurrencyConversion {
  from: string;
  to: string;
  exchangeRateUsed: number;
}

export interface PassengerTotalFare {
  totalFare: number;
  totalTaxAmount?: number;
  currency: string;
  baseFareAmount?: number;
  baseFareCurrency?: string;
  equivalentAmount?: number;
  equivalentCurrency?: string;
  constructionAmount?: number;
  constructionCurrency?: string;
  exchangeRateOne?: number;
  // Comisión de agencia: vistos solo en Revalidate Itinerary.
  commissionPercentage?: number;
  commissionAmount?: number;
  cat35CommissionPercentage?: number;
  cat35CommissionAmount?: number;
  cat35MarkupAmount?: number;
  commissionAmountInEquivalent?: number;
  commissionSource?: string;
}

export interface TotalFare {
  totalPrice: number;
  totalTaxAmount?: number;
  currency: string;
  baseFareAmount?: number;
  baseFareCurrency?: string;
  constructionAmount?: number;
  constructionCurrency?: string;
  equivalentAmount?: number;
  equivalentCurrency?: string;
}

/** Availability of the segment within a fare component. */
export interface FareComponentSegmentDetail {
  bookingCode?: string;
  cabinCode?: string;
  mealCode?: string;
  seatsAvailable?: number;
  availabilityBreak?: boolean;
  fareBreakPoint?: boolean;
}

export interface FareMessage {
  type: string;
  code: string;
  /** Seen in the Revalidate sandbox. */
  carrier?: string;
  info: string;
}

// ---------------------------------------------------------------------------
// Respuesta tal cual la manda Sabre (con `ref`). Interna: el SDK expone la desnormalizada.
// ---------------------------------------------------------------------------

export interface RawFareComponent extends DescriptorRef {
  beginAirport?: string;
  endAirport?: string;
  segments?: Array<{ segment: FareComponentSegmentDetail }>;
}

export interface RawBaggageInformation extends Omit<BaggageInformation, 'allowance'> {
  allowance?: DescriptorRef;
}

export interface RawPassengerInfo extends Omit<PassengerInfo, 'fareComponents' | 'taxes' | 'taxSummaries' | 'obFees' | 'baggageInformation'> {
  fareComponents?: RawFareComponent[];
  taxes?: DescriptorRef[];
  taxSummaries?: DescriptorRef[];
  obFees?: DescriptorRef[];
  baggageInformation?: RawBaggageInformation[];
}

export interface RawFare extends Omit<Fare, 'passengerInfoList' | 'validatingCarriers'> {
  passengerInfoList: Array<{ passengerInfo: RawPassengerInfo }>;
  validatingCarriers?: DescriptorRef[];
}

export interface RawSoldOutLeg extends Omit<SoldOutLeg, keyof Leg | 'soldOutSchedules'>, DescriptorRef {
  soldOutSchedules?: Array<Omit<SoldOutSchedule, keyof ScheduleDesc> & DescriptorRef>;
}

export interface RawSoldOut extends Omit<SoldOut, 'soldOutLegs'> {
  soldOutLegs?: RawSoldOutLeg[];
}

/** Sin `fare` cuando Sabre no encontró tarifa: con varias familias, llega una entrada por familia (#350). */
export interface RawPricingInformation extends Omit<PricingInformation, 'fare' | 'soldOut'> {
  fare?: RawFare;
  soldOut?: RawSoldOut;
}

export interface RawItinerary extends Omit<Itinerary, 'legs' | 'pricingInformation' | 'unpricedInformation'> {
  legs: DescriptorRef[];
  pricingInformation: RawPricingInformation[];
}

export interface RawItineraryGroup {
  groupDescription: { legDescriptions: LegDescription[] };
  itineraries: RawItinerary[];
}

/** Contenido de `groupedItineraryResponse` tal cual llega de Sabre. */
export interface RawGroupedItineraryResponse {
  version: string;
  messages?: ItineraryMessage[];
  statistics?: { itineraryCount: number };
  scheduleDescs?: ScheduleDesc[];
  taxDescs?: TaxDesc[];
  taxSummaryDescs?: TaxSummaryDesc[];
  obFeeDescs?: ObFeeDesc[];
  fareComponentDescs?: FareComponentDesc[];
  validatingCarrierDescs?: ValidatingCarrierDesc[];
  baggageAllowanceDescs?: BaggageAllowanceDesc[];
  legDescs?: LegDesc[];
  itineraryGroups?: RawItineraryGroup[];
}

// ---------------------------------------------------------------------------
// Respuesta desnormalizada (superficie pública)
// ---------------------------------------------------------------------------

/** Leg with its schedules resolved. */
export interface Leg extends Omit<LegDesc, 'schedules'> {
  schedules: LegSchedule[];
}

/** Resolved schedule, with what the leg's reference adds. */
export type LegSchedule = ScheduleDesc & Omit<LegScheduleRef, 'ref'>;

/** Segment of a fare component: what the descriptor has plus the availability of the itinerary. */
export interface FareComponentSegment {
  segment: FareComponentDescSegment['segment'] & FareComponentSegmentDetail;
}

/** Resolved fare component: descriptor + data specific to the itinerary. */
export interface FareComponent extends Omit<FareComponentDesc, 'segments'> {
  beginAirport?: string;
  endAirport?: string;
  segments?: FareComponentSegment[];
}

export interface BaggageInformation {
  provisionType?: string;
  airlineCode?: string;
  /** Segment indexes, not references to descriptors. */
  segments?: Array<{ id: number }>;
  allowance?: BaggageAllowanceDesc;
}

export interface PassengerInfo {
  passengerType: string;
  passengerNumber?: number;
  nonRefundable?: boolean;
  fareComponents?: FareComponent[];
  taxes?: TaxDesc[];
  taxSummaries?: TaxSummaryDesc[];
  obFees?: ObFeeDesc[];
  currencyConversion?: CurrencyConversion;
  passengerTotalFare?: PassengerTotalFare;
  baggageInformation?: BaggageInformation[];
  // Vistos solo en Revalidate Itinerary.
  fareMessages?: FareMessage[];
  fareCalcLine?: { info: string };
}

export interface Fare {
  mandatoryInd?: boolean;
  validatingCarrierCode?: string;
  vita?: boolean;
  eTicketable?: boolean;
  lastTicketDate?: string;
  lastTicketTime?: string;
  governingCarriers?: string;
  passengerInfoList: Array<{ passengerInfo: PassengerInfo }>;
  totalFare?: TotalFare;
  validatingCarriers?: ValidatingCarrierDesc[];
}

export interface PricingInformation {
  pricingSubsource?: string;
  /** E.g. `ATPCO`. Seen in Revalidate and in the BFM sandbox. */
  distributionModel?: string;
  fare: Fare;
  /** In the spec, but never seen together with `fare`. See `UnpricedInformation`. */
  soldOut?: SoldOut;
}

/**
 * Schedule without a fare (`soldOutSchedules[]`): the resolved schedule plus the brand and the
 * reason. From the spec; only seen empty. If the response does not describe the schedule, only its
 * `id`, the brand and the reason are present.
 */
export interface SoldOutSchedule extends Pick<ScheduleDesc, 'id'>, Partial<Omit<ScheduleDesc, 'id'>> {
  /** Same values as `SoldOut.status`. */
  status?: string;
  /** Brand code. */
  code?: string;
  brandName?: string;
  programId?: string;
  programCode?: string;
  programDescription?: string;
  programSystemCode?: string;
}

/**
 * Leg without a fare (`soldOutLegs[]`): the resolved leg plus the brand and the reason. If the
 * response does not describe the leg, or one of its schedules, `schedules` is absent: the brand is
 * kept, and the fares of the other entries are not lost.
 */
export interface SoldOutLeg extends Pick<Leg, 'id'>, Partial<Omit<Leg, 'id'>> {
  /** Same values as `SoldOut.status`. */
  status?: string;
  /** Brand (fare family) that has no fare, e.g. `BL`. */
  brandCode?: string;
  /** E.g. `LIGHT`. */
  brandDescription?: string;
  programId?: string;
  programCode?: string;
  programName?: string;
  programSystemCode?: string;
  soldOutSchedules?: SoldOutSchedule[];
}

/** Why Sabre returned no fare. Despite its name, it does not always mean sold out: see `status`. */
export interface SoldOut {
  /**
   * `A`: the class is not available. `O`: the class is not offered. `F`: no fare found or
   * applicable. Only `F` has been seen.
   */
  status?: string;
  soldOutLegs?: SoldOutLeg[];
}

/**
 * Entry of Sabre's `pricingInformation[]` that came without `fare`. Seen when asking for several
 * brands (`MultipleBrandedFares`): Sabre sends one entry per brand, also for those with no fare. The
 * brand is in `soldOut.soldOutLegs[].brandCode`.
 */
export interface UnpricedInformation extends Omit<PricingInformation, 'fare'> {}

export interface Itinerary {
  id: number;
  pricingSource?: string;
  /** Seen only in Revalidate Itinerary. */
  currentItinerary?: boolean;
  /** Seen in the BFM sandbox; meaning not confirmed. */
  diversitySwapper?: { weighedPrice?: number };
  legs: Leg[];
  /**
   * Only the entries with `fare`, in Sabre's order. It is empty if none has one. The others are in
   * `unpricedInformation`.
   */
  pricingInformation: PricingInformation[];
  /** Entries that Sabre sent without `fare`, in its order. Absent if there are none. */
  unpricedInformation?: UnpricedInformation[];
}

export interface ItineraryGroup {
  groupDescription: { legDescriptions: LegDescription[] };
  itineraries: Itinerary[];
}

/**
 * `groupedItineraryResponse` with each `ref` resolved to the full object. The descriptor arrays
 * (`scheduleDescs`, `legDescs`, …) are no longer exposed: their content lives inside each
 * itinerary.
 */
export interface GroupedItineraryResponse {
  version: string;
  messages: ItineraryMessage[];
  statistics?: { itineraryCount: number };
  itineraryGroups: ItineraryGroup[];
}

// ---------------------------------------------------------------------------
// Desnormalizador
// ---------------------------------------------------------------------------

/**
 * Resuelve cada `{ ref, ...resto }` a `{ ...descriptor, ...resto }` (sin `ref`; el `id` del
 * descriptor se conserva). En los componentes de tarifa, `segments` se fusiona elemento a
 * elemento: el descriptor aporta `stopover` y el itinerario la disponibilidad; si los dos
 * traen `segments` con distinto largo, la respuesta es malformada.
 *
 * Las entradas de `pricingInformation[]` sin `fare` se separan en `unpricedInformation[]`, para que
 * `fare` siga siendo obligatorio en las demás (#350).
 *
 * Un `ref` sin descriptor con ese `id` es una respuesta malformada: lanza `SabreError`
 * no reintentable en vez de devolver un objeto a medias, salvo dentro de `soldOut`, que solo informa. No muta la entrada.
 */
export function denormalizeGroupedItineraryResponse(raw: RawGroupedItineraryResponse, service: string): GroupedItineraryResponse {
  const resolver = new Resolver(raw, service);
  return {
    version: raw.version,
    messages: raw.messages ?? [],
    ...(raw.statistics === undefined ? {} : { statistics: raw.statistics }),
    itineraryGroups: (raw.itineraryGroups ?? []).map((group) => ({
      groupDescription: group.groupDescription,
      itineraries: group.itineraries.map((itinerary) => resolver.itinerary(itinerary)),
    })),
  };
}

class Resolver {
  readonly #service: string;
  readonly #schedules: Map<number, ScheduleDesc>;
  readonly #legs: Map<number, LegDesc>;
  readonly #taxes: Map<number, TaxDesc>;
  readonly #taxSummaries: Map<number, TaxSummaryDesc>;
  readonly #obFees: Map<number, ObFeeDesc>;
  readonly #fareComponents: Map<number, FareComponentDesc>;
  readonly #validatingCarriers: Map<number, ValidatingCarrierDesc>;
  readonly #baggageAllowances: Map<number, BaggageAllowanceDesc>;

  constructor(raw: RawGroupedItineraryResponse, service: string) {
    this.#service = service;
    this.#schedules = byId(raw.scheduleDescs);
    this.#legs = byId(raw.legDescs);
    this.#taxes = byId(raw.taxDescs);
    this.#taxSummaries = byId(raw.taxSummaryDescs);
    this.#obFees = byId(raw.obFeeDescs);
    this.#fareComponents = byId(raw.fareComponentDescs);
    this.#validatingCarriers = byId(raw.validatingCarrierDescs);
    this.#baggageAllowances = byId(raw.baggageAllowanceDescs);
  }

  itinerary(itinerary: RawItinerary): Itinerary {
    const pricingInformation: PricingInformation[] = [];
    const unpricedInformation: UnpricedInformation[] = [];
    for (const { fare, soldOut, ...rest } of itinerary.pricingInformation) {
      const entry: UnpricedInformation = { ...rest, ...(soldOut === undefined ? {} : { soldOut: this.#soldOut(soldOut) }) };
      if (fare === undefined) unpricedInformation.push(entry);
      else pricingInformation.push({ ...entry, fare: this.#fare(fare) });
    }
    return {
      ...itinerary,
      legs: itinerary.legs.map((ref) => this.#leg(ref)),
      pricingInformation,
      ...(unpricedInformation.length === 0 ? {} : { unpricedInformation }),
    };
  }

  /**
   * `soldOut` solo informa: un `ref` sin descriptor no lanza, como los demás, porque se perderían las
   * tarifas con precio. Se conserva lo que sí llegó, con el `ref` como `id`.
   */
  #soldOut({ soldOutLegs, ...rest }: RawSoldOut): SoldOut {
    if (soldOutLegs === undefined) return rest;
    return { ...rest, soldOutLegs: soldOutLegs.map((leg) => this.#soldOutLeg(leg)) };
  }

  #soldOutLeg({ ref, soldOutSchedules, ...site }: RawSoldOutLeg): SoldOutLeg {
    const { schedules, ...leg }: Partial<LegDesc> = this.#legs.get(ref) ?? {};
    // Todos o ninguno: una lista con huecos parecería un tramo con menos vuelos.
    const resolved = schedules?.every((schedule) => this.#schedules.has(schedule.ref)) ? schedules : undefined;
    return {
      ...leg,
      id: ref,
      ...(resolved === undefined ? {} : { schedules: resolved.map((schedule) => this.#merge(this.#schedules, 'scheduleDescs', schedule)) }),
      ...site,
      ...(soldOutSchedules === undefined
        ? {}
        : { soldOutSchedules: soldOutSchedules.map(({ ref: id, ...schedule }) => ({ ...this.#schedules.get(id), id, ...schedule })) }),
    };
  }

  #leg(ref: DescriptorRef): Leg {
    const leg = this.#merge(this.#legs, 'legDescs', ref);
    return { ...leg, schedules: leg.schedules.map((schedule) => this.#merge(this.#schedules, 'scheduleDescs', schedule)) };
  }

  #fare(fare: RawFare): Fare {
    const { validatingCarriers, ...rest } = fare;
    return {
      ...rest,
      passengerInfoList: fare.passengerInfoList.map(({ passengerInfo, ...entry }) => ({
        ...entry,
        passengerInfo: this.#passengerInfo(passengerInfo),
      })),
      ...(validatingCarriers === undefined
        ? {}
        : {
            validatingCarriers: validatingCarriers.map((ref) => this.#merge(this.#validatingCarriers, 'validatingCarrierDescs', ref)),
          }),
    };
  }

  #passengerInfo(info: RawPassengerInfo): PassengerInfo {
    const { fareComponents, taxes, taxSummaries, obFees, baggageInformation, ...rest } = info;
    const result: PassengerInfo = { ...rest };
    if (fareComponents !== undefined) result.fareComponents = fareComponents.map((ref) => this.#fareComponent(ref));
    if (taxes !== undefined) result.taxes = taxes.map((ref) => this.#merge(this.#taxes, 'taxDescs', ref));
    if (taxSummaries !== undefined) {
      result.taxSummaries = taxSummaries.map((ref) => this.#merge(this.#taxSummaries, 'taxSummaryDescs', ref));
    }
    if (obFees !== undefined) result.obFees = obFees.map((ref) => this.#merge(this.#obFees, 'obFeeDescs', ref));
    if (baggageInformation !== undefined) {
      result.baggageInformation = baggageInformation.map(({ allowance, ...bag }) => ({
        ...bag,
        ...(allowance === undefined ? {} : { allowance: this.#merge(this.#baggageAllowances, 'baggageAllowanceDescs', allowance) }),
      }));
    }
    return result;
  }

  #fareComponent(ref: RawFareComponent): FareComponent {
    const desc = this.#lookup(this.#fareComponents, 'fareComponentDescs', ref.ref);
    const { ref: _ref, segments: siteSegments, ...site } = ref;
    const { segments: descSegments, ...descRest } = desc;
    if (descSegments !== undefined && siteSegments !== undefined && descSegments.length !== siteSegments.length) {
      throw this.#malformed(`fareComponents with ${siteSegments.length} segments and fareComponentDescs ${ref.ref} with ${descSegments.length}`);
    }
    const segments = mergeSegments(descSegments, siteSegments);
    return { ...descRest, ...site, ...(segments === undefined ? {} : { segments }) };
  }

  /** `{ ref, ...resto }` → `{ ...descriptor, ...resto }`. */
  #merge<T extends { id: number }>(index: Map<number, T>, kind: string, ref: DescriptorRef): T {
    const { ref: id, ...site } = ref;
    return { ...this.#lookup(index, kind, id), ...site };
  }

  #lookup<T>(index: Map<number, T>, kind: string, id: number): T {
    const desc = index.get(id);
    if (desc === undefined) throw this.#malformed(`ref ${id} has no descriptor in ${kind}`);
    return desc;
  }

  #malformed(detail: string): SabreError {
    return new SabreError(`${this.#service}: malformed response, ${detail}`, { retryable: false });
  }
}

function byId<T extends { id: number }>(descs: T[] | undefined): Map<number, T> {
  return new Map((descs ?? []).map((desc) => [desc.id, desc]));
}

function mergeSegments(
  desc: FareComponentDescSegment[] | undefined,
  site: Array<{ segment: FareComponentSegmentDetail }> | undefined,
): FareComponentSegment[] | undefined {
  if (desc === undefined && site === undefined) return undefined;
  // Los largos ya se validaron iguales cuando vienen los dos.
  const length = desc?.length ?? site?.length ?? 0;
  return Array.from({ length }, (_, i) => ({
    segment: { ...desc?.[i]?.segment, ...site?.[i]?.segment },
  }));
}

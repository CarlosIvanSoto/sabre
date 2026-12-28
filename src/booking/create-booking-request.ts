// Tipos del request de Create Booking (Booking Management API v1, Swagger v1.33).
// Ver sabre-wiki/wiki/entities/booking-management-api.md, sección "Request ATPCO por flightDetails".
//
// Tier 1: se tipa el camino ATPCO (`flightDetails`), viajeros, contacto y agencia. Los caminos
// NDC (`flightOffer`), hotel, auto y perfiles quedan fuera del tipo.

export type CreateBookingErrorPolicy =
  | 'HALT_ON_ERROR'
  | 'DO_NOT_HALT_ON_FLIGHT_PRICING_ERROR'
  | 'DO_NOT_HALT_ON_HOTEL_BOOKING_ERROR'
  | 'DO_NOT_HALT_ON_ANCILLARY_BOOKING_ERROR'
  | 'DO_NOT_HALT_ON_SEAT_BOOKING_ERROR'
  | 'HALT_ON_INVALID_MINIMUM_CONNECTING_TIME_ERROR'
  | 'DO_NOT_HALT_ON_CAR_BOOKING_ERROR'
  | 'DO_NOT_HALT_ON_IDENTITY_DOCUMENT_WARNING';

/** Body of `POST /v1/trip/orders/createBooking`. No field is required at the top level. */
export interface CreateBookingRequest {
  /** By default Sabre applies `HALT_ON_ERROR`. */
  errorHandlingPolicy?: CreateBookingErrorPolicy[];
  /** Changes the PCC. Sabre does not revert the context after booking. */
  targetPcc?: string;
  /** Default: `'Create Booking'`. */
  receivedFrom?: string;
  asynchronousUpdateWaitTime?: number;
  agency?: BookingAgency;
  flightDetails?: FlightDetails;
  travelers?: BookTraveler[];
  /** The first phone must be the agency's, followed by the traveler's. */
  contactInfo?: BookContactInformation;
  /** `Payment` in the spec (forms of payment). Untyped in Tier 1. */
  payment?: Record<string, unknown>;
  /** `BookRemark[]` in the spec. Untyped in Tier 1. */
  remarks?: Array<Record<string, unknown>>;
  /** `OtherServiceInformation[]` in the spec (OSI). Untyped in Tier 1. */
  otherServices?: Array<Record<string, unknown>>;
  /** `YYYY-MM-DD`. */
  retentionEndDate?: string;
  retentionLabel?: string;
  sendLoyaltiesToAllAirlines?: boolean;
}

export type FlightStatusCode = 'NO' | 'NN' | 'UC' | 'US' | 'UN' | 'UU' | 'LL' | 'HL';

/** ATPCO/LCC booking: flights to book and how to price them. */
export interface FlightDetails {
  /** 1–16 flights. */
  flights: FlightToBook[];
  /** 1–10 blocks: one per passenger type if you want different mark-ups or commissions. */
  flightPricing?: PricingDetails[];
  /** If empty, Sabre halts on `NO`, `UC`, `US`, `UN`, `UU`, `LL` or `HL`. */
  haltOnFlightStatusCodes?: FlightStatusCode[];
  /** Rebooks the unconfirmed flights at the lowest fare. It can raise the price. */
  retryBookingUnconfirmedFlights?: boolean;
}

export interface FlightToBook {
  /** Flight number of the marketing airline (1–9999). */
  flightNumber: number;
  /** 2-character IATA code of the marketing airline. */
  airlineCode: string;
  fromAirportCode: string;
  toAirportCode: string;
  /** `YYYY-MM-DD`, local time of the airport. */
  departureDate: string;
  /** `HH:MM`, without seconds or offset. */
  departureTime: string;
  bookingClass: string;
  /** Required in the spec even though its description says "default `NN`". */
  flightStatusCode: string;
  isMarriageGroup?: boolean;
  /** Default: `ATPCO`. */
  source?: 'ATPCO' | 'LCC';
  seats?: BookSeat[];
  changeOfGaugeSeats?: BookGenericSeat[];
  /** Passive bookings only. */
  confirmationId?: string;
  /** Passive bookings only, `YYYY-MM-DD`. */
  arrivalDate?: string;
  /** Passive bookings only, `HH:MM`. */
  arrivalTime?: string;
}

export interface BookGenericSeat {
  /** 1-based index of the traveler in `travelers[]`. */
  travelerIndex: number;
  /** E.g. `12A`. It cannot be combined with `areaPreferences`. */
  number?: string;
}

export type SeatAreaPreference = 'AISLE' | 'BULKHEAD' | 'FRONT' | 'LEFT_SIDE' | 'RIGHT_SIDE' | 'TAIL' | 'WINDOW';

export interface BookSeat extends BookGenericSeat {
  /** Up to 3 preferences that do not conflict. It cannot be combined with `number`. */
  areaPreferences?: SeatAreaPreference[];
}

export interface PricingDetails {
  /** 1–2 thresholds. If the price exceeds them, Sabre stops with `UNABLE_TO_PRICE_FLIGHTS_THRESHOLD_EXCEEDED`. */
  priceComparisons?: PriceComparison[];
  qualifiers?: PricingQualifiers;
}

export type PriceComparisonType = 'INCREASE_BY_AMOUNT' | 'INCREASE_BY_PERCENT' | 'DECREASE_BY_AMOUNT' | 'DECREASE_BY_PERCENT';

/** No currency field: it is compared with the price in the pricing currency (not confirmed). */
export interface PriceComparison {
  /** Decimal amount as a string, ancillaries included. */
  desiredAmount: string;
  comparisonType: PriceComparisonType;
  /** Threshold as an amount. It cannot be combined with `percent`. */
  amount?: string;
  /** Threshold as a percentage. It cannot be combined with `amount`. */
  percent?: string;
}

/**
 * Subset of `PricingQualifiers` (some 40 fields in the spec) that Tier 1 uses. Flight indexes are
 * 1-based.
 */
export interface PricingQualifiers {
  passengersPricing?: PassengerPricing[];
  validatingAirlineCode?: string;
  currencyPricing?: string;
  brandedFares?: BrandedFare[];
  specificFares?: SpecificFare[];
  flightIndices?: number[];
  rebookLowestFares?: boolean;
  cabinCode?: string;
  excludeBasicEconomyFares?: boolean;
  usePrivateFare?: boolean;
  usePublicFare?: boolean;
  useNetFare?: boolean;
  /** Default: `true`. */
  priceWithTaxes?: boolean;
  payment?: PaymentMethod;
  commissionAmount?: string;
  commissionPercentage?: string;
  tourCode?: string;
  travelerIndices?: number[];
}

export interface PassengerPricing {
  /** `ADT`; for infants, `INF`. */
  passengerCode?: string;
  /** With a lowercase "p", exactly as in the spec. */
  numberOfpassengers?: number;
  forcePassengerCode?: boolean;
}

export interface BrandedFare {
  brandCode: string;
  flightIndices?: number[];
}

export interface SpecificFare {
  fareBasisCode: string;
  flightIndices?: number[];
}

/** 1-based indexes of `payment.formsOfPayment[]`. */
export interface PaymentMethod {
  primaryFormOfPayment: number;
  secondaryFormOfPayment?: number;
  amountOnSecondFormOfPayment?: string;
}

export type TravelerTitle =
  | 'Mr'
  | 'Mrs'
  | 'Ms'
  | 'Dr'
  | 'Miss'
  | 'Mstr'
  | 'Mlle'
  | 'Sir'
  | 'Father'
  | 'Sister'
  | 'Brother'
  | 'Reverend'
  | 'Lt'
  | 'Capt'
  | 'Congressman'
  | 'Duke'
  | 'Duchess'
  | 'Prof';

export interface BookTraveler {
  title?: TravelerTitle;
  givenName?: string;
  /** No digits. */
  surname?: string;
  /** `YYYY-MM-DD`. Required for infants (SSR `INFT`). */
  birthDate?: string;
  /** `ADT`; for infants, `INF`, `INY` or `INS`. */
  passengerCode?: string;
  nameReferenceCode?: string;
  emails?: string[];
  phones?: TravelerPhone[];
  /** `BookIdentityDocument[]` in the spec. Untyped in Tier 1. */
  identityDocuments?: Array<Record<string, unknown>>;
  /** `LoyaltyProgram[]` in the spec. Untyped in Tier 1. */
  loyaltyPrograms?: Array<Record<string, unknown>>;
  /** `BookSpecialService[]` in the spec (SSR). Untyped in Tier 1. */
  specialServices?: Array<Record<string, unknown>>;
  formOfPaymentIndices?: number[];
  /** 1-based index of the infant assigned to this adult. */
  infantTravelerIndex?: number;
  employerIndex?: number;
}

export interface TravelerPhone {
  /** Digits, `+` and `-` only. */
  number: string;
  /** `H` home, `B` business, `C` cell phone, `M` mobile. */
  label?: 'H' | 'B' | 'C' | 'M';
}

export interface BookContactInformation {
  emails?: string[];
  /** Digits, `+` and `-` only. */
  phones?: string[];
  faxes?: string[];
  emergencyPhones?: string[];
}

export type TicketingPolicy = 'TODAY' | 'ALREADY_TICKETED' | 'FUTURE_TICKETING' | 'TICKETING_TIME_LIMIT';

/** `Agency` in the spec. Address and contacts are untyped in Tier 1. */
export interface BookingAgency {
  ticketingPolicy?: TicketingPolicy;
  agencyCustomerNumber?: string;
  address?: Record<string, unknown>;
  contactInfo?: Record<string, unknown>;
  futureTicketingPolicy?: Record<string, unknown>;
  ticketingTimeLimitPolicy?: Record<string, unknown>;
}

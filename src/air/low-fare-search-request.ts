// Wrapper de request `OTA_AirLowFareSearchRQ` (v5), compartido por Bargain Finder Max y
// Revalidate Itinerary. Ver sabre-wiki/wiki/concepts/modelo-de-itinerario.md.
//
// Se tipan los campos confirmados por los ejemplos del wiki; el schema real de Sabre es mucho
// más amplio, así que cada bloque acepta campos extra sin tiparlos.

export interface LowFareSearchLocation {
  LocationCode: string;
  [key: string]: unknown;
}

export interface LowFareSearchRequestorId {
  Type: string;
  ID: string;
  CompanyName: { Code: string; [key: string]: unknown };
  [key: string]: unknown;
}

export interface LowFareSearchSource {
  /** PCC to search from. The SDK does not inject it. */
  PseudoCityCode: string;
  RequestorID: LowFareSearchRequestorId;
  [key: string]: unknown;
}

/** Exact flight to revalidate (`OriginDestinationInformation[].TPA_Extensions.Flight[]`). */
export interface LowFareSearchFlight {
  /** `"A"` in Sabre's example; meaning not confirmed. */
  Type: string;
  Number: number;
  /** Local date and time without offset. */
  DepartureDateTime: string;
  ArrivalDateTime: string;
  ClassOfService: string;
  OriginLocation: LowFareSearchLocation;
  DestinationLocation: LowFareSearchLocation;
  Airline: { Marketing: string; Operating?: string; [key: string]: unknown };
  [key: string]: unknown;
}

export interface LowFareSearchOriginDestination {
  /** Local date and time without offset, e.g. `2026-09-11T20:00:00`. */
  DepartureDateTime: string;
  OriginLocation: LowFareSearchLocation;
  DestinationLocation: LowFareSearchLocation;
  /** Revalidate Itinerary only. `false` in Sabre's example; effect of `true` not confirmed. */
  Fixed?: boolean;
  TPA_Extensions?: {
    /** Revalidate Itinerary only: fixes the exact flights of the leg. */
    Flight?: LowFareSearchFlight[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface LowFareSearchTravelPreferences {
  /** `0` = nonstop only. */
  MaxStopsQuantity?: number;
  /** Filter by airline. */
  VendorPref?: Array<{ Code: string; [key: string]: unknown }>;
  TPA_Extensions?: {
    /** Revalidate Itinerary only. `"L"` in Sabre's example; meaning not confirmed. */
    VerificationItinCallLogic?: { Value: string; [key: string]: unknown };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface LowFareSearchPassengerTypeQuantity {
  /** Passenger type, e.g. `ADT`. */
  Code: string;
  Quantity: number;
  [key: string]: unknown;
}

export interface LowFareSearchTravelerInfoSummary {
  AirTravelerAvail: Array<{ PassengerTypeQuantity: LowFareSearchPassengerTypeQuantity[]; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface LowFareSearchTpaExtensions {
  IntelliSellTransaction?: {
    /** Specific to Sabre, e.g. `50ITINS`; exact meaning not confirmed. */
    RequestType: { Name: string; [key: string]: unknown };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/** Content of `OTA_AirLowFareSearchRQ`. */
export interface OtaAirLowFareSearchRq {
  /** `"5"`. The SDK does not fill it in. */
  Version: string;
  POS: { Source: LowFareSearchSource[]; [key: string]: unknown };
  OriginDestinationInformation: LowFareSearchOriginDestination[];
  TravelPreferences?: LowFareSearchTravelPreferences;
  TravelerInfoSummary: LowFareSearchTravelerInfoSummary;
  TPA_Extensions?: LowFareSearchTpaExtensions;
  [key: string]: unknown;
}

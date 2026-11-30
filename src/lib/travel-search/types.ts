/**
 * Shared shapes for the flight & hotel search engine (src/lib/travel-search).
 * Pure types: safe to import from client components.
 */

export type Brand = 'aviasales' | 'booking' | 'agoda' | 'tripcom';

/** Where a click came from. Sent to Travelpayouts as sub_id, so earnings can be split by page. */
export type Surface = 'flight-search' | 'hotel-search' | 'trip-flights' | 'trip-hotels' | 'radar' | 'app';

export interface PartnerLink {
    brand: Brand;
    label: string;
    /** Signed /api/go redirect (tracks the click, adds the affiliate marker). */
    goUrl: string;
}

// ─── Flights ────────────────────────────────────────────────────────────────

export interface FlightLeg {
    from: string; // IATA
    to: string; // IATA
    /** Local departure time with offset, e.g. 2026-12-15T07:25:00+02:00. */
    departAt: string | null;
    /** Local arrival time with offset, when the provider gives it. */
    arriveAt: string | null;
    durationMin: number | null;
    stops: number;
    /** Connection airports, in order. */
    via: string[];
}

export type FlightTag = 'best' | 'cheapest' | 'fastest' | 'direct';

export interface FlightOption {
    id: string;
    /** Total for all passengers, in `currency`. */
    price: number;
    pricePerPerson: number;
    currency: string;
    /** Marketing carrier IATA codes, e.g. ["AY"]. */
    airlines: string[];
    airlineNames: string[];
    flightNumbers: string[];
    outbound: FlightLeg;
    inbound: FlightLeg | null;
    /** Outbound + inbound flying time. */
    totalDurationMin: number | null;
    /** Most stops on any leg. */
    stops: number;
    source: 'travelpayouts' | 'duffel';
    /** true = bookable price right now; false = price other travellers found in the last ~48h. */
    isLive: boolean;
    book: PartnerLink;
    tags: FlightTag[];
    score: number;
}

export interface FlightSearchParams {
    origin: string; // IATA or city
    destination: string; // IATA or city
    departDate: string; // YYYY-MM-DD
    returnDate?: string | null;
    adults: number;
    currency: string;
    surface: Surface;
}

export interface CalendarDay {
    date: string; // YYYY-MM-DD
    price: number; // cheapest per person
}

export interface FlightAnalysis {
    count: number;
    bestId: string | null;
    cheapestId: string | null;
    fastestId: string | null;
    /** Cheapest direct option per person, when any direct flight exists. */
    directFrom: number | null;
    priceRange: [number, number] | null;
    /** Short plain-language findings, most useful first. */
    verdict: string[];
    /** How today's cheapest compares with the rest of the month. */
    priceLevel: 'low' | 'typical' | 'high' | null;
    /** A nearby departure date that is cheaper for the same trip length. */
    dateTip: { date: string; price: number; saving: number } | null;
    /** ±3 days around the chosen date (cheapest per person per day). */
    calendar: CalendarDay[];
}

export interface FlightSearchResult {
    query: {
        origin: string;
        destination: string;
        originName: string;
        destinationName: string;
        departDate: string;
        returnDate: string | null;
        adults: number;
        currency: string;
    };
    options: FlightOption[];
    analysis: FlightAnalysis;
    /** Extra partner sites to compare the same search on. */
    compare: PartnerLink[];
    meta: {
        sources: string[];
        live: boolean;
        warnings: string[];
        generatedAt: string;
    };
}

// ─── Hotels ─────────────────────────────────────────────────────────────────

export type HotelTag = 'best-value' | 'cheapest' | 'best-rated' | 'closest' | 'free-cancellation' | 'breakfast';

export interface HotelOption {
    id: string;
    name: string;
    stars: number | null;
    /** Guest score out of 10. */
    reviewScore: number | null;
    reviewCount: number | null;
    address: string | null;
    lat: number | null;
    lng: number | null;
    /** Straight-line distance to the city centre. */
    distanceKm: number | null;
    photo: string | null;
    pricePerNight: number;
    totalPrice: number;
    currency: string;
    nights: number;
    roomName: string | null;
    refundable: boolean;
    breakfast: boolean;
    source: 'liteapi';
    book: PartnerLink;
    compare: PartnerLink[];
    tags: HotelTag[];
    score: number;
}

export interface HotelSearchParams {
    /** Free text city ("Barcelona") or the label of a picked place. */
    destination: string;
    /** Google place ID from the destination picker (exact centre + country). */
    placeId?: string | null;
    checkIn: string; // YYYY-MM-DD
    checkOut: string; // YYYY-MM-DD
    adults: number;
    currency: string;
    surface: Surface;
    /** Known centre (from a planned trip) to measure distances from. */
    center?: { lat: number; lng: number } | null;
    countryCode?: string | null;
}

export interface HotelAnalysis {
    count: number;
    bestValueId: string | null;
    cheapestId: string | null;
    bestRatedId: string | null;
    closestId: string | null;
    medianPerNight: number | null;
    priceRange: [number, number] | null;
    refundableCount: number;
    verdict: string[];
}

export interface HotelSearchResult {
    query: {
        destination: string;
        checkIn: string;
        checkOut: string;
        nights: number;
        adults: number;
        currency: string;
    };
    options: HotelOption[];
    analysis: HotelAnalysis;
    compare: PartnerLink[];
    meta: {
        sources: string[];
        warnings: string[];
        generatedAt: string;
    };
}

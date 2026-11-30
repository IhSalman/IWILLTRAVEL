/**
 * Shared TypeScript types for the 8-Agent Itinerary System
 * 
 * Standardized 8-Agent Sequential Pipeline:
 * Agent 1: Discovery    -> Grounding data acquisition
 * Agent 2: Planning     -> Strategic skeleton generation
 * Agent 3: Research     -> Market procurement (Flights/Hotels)
 * Agent 4: Finance      -> Economic audit & optimization
 * Agent 5: Experience   -> Cultural & local enrichment
 * Agent 6: Logistics    -> Spatial/Route optimization
 * Agent 7: ESG          -> Sustainability scoring
 * Agent 8: Composer     -> Final synthesis & narrative
 */

import type { ESGReport } from '@/lib/esg-calculator';
import type { ResolvedDestination } from '@/lib/geo/destination';
import type { AreaPlace } from './tools';
import type { WikiFact } from '@/lib/enrichment/wikipedia';
import type { MealPick } from '@/lib/agents/meal-planner';
import type { DayRouteLeg, TripSchedule } from './agents/schedule';
import type { FlightOption, HotelOption } from '@/lib/travel-search/types';

// ─── VERIFICATION ────────────────────────────────────────────────────────────

/** Proof attached to every place a traveller sees. */
export interface Verification {
    status: 'verified' | 'needs_check';
    sources: string[]; // 'google_places' | 'openstreetmap' | 'wikidata'
    checks: string[]; // geo-gate checks that passed, plus e.g. 'open_at_time'
    checkedAt: string;
}

/** A venue in the Truth Pool: a geofenced, gate-checked Google place. */
export type PoolVenue = AreaPlace & {
    /** Short ID the planner LLM uses ("V12"). */
    vid: string;
    score: number;
    verification: Verification;
    /** Matching English Wikipedia article, when one exists nearby. */
    wiki?: WikiFact;
};

export type Dietary = 'none' | 'halal' | 'vegetarian' | 'vegan';

// ─── USER INPUT ──────────────────────────────────────────────────────────────

export interface AgentInput {
    destination: string;
    /** Place ID picked from autocomplete; wins over free text. */
    destinationPlaceId?: string;
    /** Set by Agent 0 before discovery. */
    resolvedDestination?: ResolvedDestination;
    dietary?: Dietary;
    days: number;
    startDate?: string;
    endDate?: string;
    budget: 'budget' | 'moderate' | 'luxury' | 'custom';
    travelStyle: 'relaxed' | 'balanced' | 'adventure' | 'cultural';
    travelerType: 'single' | 'couple' | 'family' | 'friends';
    interests: string[];
    transport: 'public' | 'rental' | 'walking';
    originCity?: string;
    includeFlights?: boolean;
    includeHotels?: boolean;
    customBudget?: number;     
    currency?: string;         
    discoveredVenues?: PoolVenue[];  // Truth Pool from Agent 1
}

// ─── AGENT 1: DISCOVERY ──────────────────────────────────────────────────────

export interface DiscoveryResult {
    venues: PoolVenue[];
    source: string;
    timestamp: string;
    fallbackUsed?: boolean;
    error?: string;
    /** Count of rejected places per reason code (wrong_country, outside_area, ...). */
    rejected: Record<string, number>;
    qualityFloor?: 'standard' | 'adaptive';
}

// ─── AGENT 2: PLANNING ───────────────────────────────────────────────────────

export interface PlanDay {
    day: number;
    date?: string;
    city: string;
    neighborhood: string;
    neighborhoodDescription?: string;
    activities: string[];
    /** Google place IDs, parallel to `activities`. */
    activityPlaceIds?: string[];
    transitNote?: string;
    /** Base city of this day (multi-city trips). */
    cityPlaceId?: string;
    /** Set on the first day in a new base city. */
    arrival?: Transfer;
}

/** Travel between two base cities on a multi-city trip. */
export interface Transfer {
    fromCity: string;
    toCity: string;
    mode: 'WALK' | 'DRIVE' | 'TRANSIT';
    minutes?: number;
    distanceKm?: number;
    transitLines?: string[];
    polyline?: string;
}

export interface PlanResult {
    plan: PlanDay[];
    researchPlan?: string[];
    error?: string;
    details?: string;
    _tokens?: any;
}

// ─── AGENT 3: RESEARCH ───────────────────────────────────────────────────────

export interface Flight {
    id?: string;
    offerId?: string;
    flightIata?: string;
    from: string;
    to: string;
    price: number;
    currency?: string;
    date: string;
    departureTime?: string;
    arrivalTime?: string;
    airline?: string;
    duration?: string;
    stops?: number;
    source?: string;
    bookingUrl?: string;
    cabin?: string;
    isEstimate?: boolean;
    tier?: 'budget' | 'value' | 'premium';
    comparisonLinks?: any;
    /** Full search result (route, legs, tags, affiliate link) when it came from the search engine. */
    option?: FlightOption;
}

export interface Hotel {
    id?: string;
    offerId?: string;
    city: string;
    name: string;
    price: number;
    currency?: string;
    rating?: number;
    stars?: number;
    source?: string;
    bookingUrl?: string;
    amenities?: string[];
    isEstimate?: boolean;
    tier?: 'budget' | 'mid-range' | 'luxury';
    comparisonLinks?: any;
    roomType?: string;
    tag?: string;
    imageUrl?: string;
    location?: string;
    /** Full search result (rating, distance, tags, affiliate links) when it came from the search engine. */
    option?: HotelOption;
}

export interface PlaceDetail {
    placeId?: string;
    name: string;
    address: string;
    rating: number;
    totalRatings: number;
    summary: string;
    photoUrl: string | null;
    openingHours: string[];
    openingHoursNext7Days?: string[];
    types: string[];
    primaryType?: string | null;
    priceLevel?: string | null;
    lat?: number;
    lng?: number;
    businessStatus?: string | null;
    googleMapsUri?: string | null;
    countryCode?: string;
    locality?: string;
    wheelchairAccessibleEntrance?: boolean | null;
    websiteUri?: string | null;
    topReviews?: { author: string; rating: number; text: string; timeAgo: string }[];
    airQuality?: {
        aqi: number;
        category: string;
        dominantPollutant: string;
        color: string;
    } | null;
}

export interface ResearchResult {
    flights: Flight[];
    hotels: Hotel[];
    placeDetails: Record<string, PlaceDetail>;
    weather?: any;
    currency?: any;
    locationCoords?: { lat: number; lng: number };
    error?: string;
    details?: string;
}

// ─── AGENT 4: FINANCE ────────────────────────────────────────────────────────

export interface FlightAnalysis {
    cheapestDay: string | null;
    averagePrice: number;
    lowestPrice: number;
    bestOption: Flight | null;
    recommendation: string;
}

export interface BudgetResult {
    isWithinBudget: boolean;
    totalCost: number;
    flightsCost: number;
    hotelsCost: number;
    dailyBudgetRemaining: number;
    adjustments: string[];
}

// ─── AGENT 5: EXPERIENCE ─────────────────────────────────────────────────────

export interface PlaceSearchResult {
    name: string;
    address: string;
    rating: number;
    totalRatings: number;
    priceLevel: number | null;
    types: string[];
    lat?: number;
    lng?: number;
    placeId?: string;
    googleMapsUri?: string | null;
}

export interface ExperienceDay {
    day: number;
    activities: PlaceSearchResult[];
    restaurants: PlaceSearchResult[];
    /** Verified lunch/dinner picks anchored to that day's stops. */
    meals?: { lunch: MealPick | null; dinner: MealPick | null };
    notes?: string[];
}

export interface ExperienceResult {
    experiences: ExperienceDay[];
    error?: string;
    details?: string;
}

// ─── AGENT 6: LOGISTICS ──────────────────────────────────────────────────────

export interface OptimizedRoute {
    optimizedRoute: string[];
    removedBacktracks: number;
    routeChanged: boolean;
    optimizedDayActivities?: Record<number, string[]>;
    intraDayDistanceSavedKm?: number;
    error?: string;
}

// ─── AGENT 7: SUSTAINABILITY (ESG) ──────────────────────────────────────────

export interface SustainabilityResult {
    report: ESGReport;
    error?: string;
}

// ─── AGENT 8: COMPOSER ───────────────────────────────────────────────────────

export interface FinalActivity {
    time: string;
    title: string;
    placeId?: string;
    googleMapsUri?: string | null;
    verification?: Verification;
    description: string;
    highlights: string[];
    photoUrl: string | null;
    editorialSummary: string;
    duration: string;
    cost: string;
    tip: string;
    rating: number;
    totalRatings: number;
    address: string;
    openingHours?: string[];
    openingHoursVerified?: boolean;
    scheduleAdjustmentNote?: string;
    source: string;
    transportNote: string;
    bookingUrl?: string;
    lat?: number;
    lng?: number;
    transitToNextMinutes?: number;
    transitToNextMode?: string;
    transitToNextKm?: number;
    mealNearby?: string;
    accessibilityNote?: string;
    category?: string;
    bestTimeToVisit?: string;
    wikipediaUrl?: string;
    wikiDescription?: string;
    /** Encoded polyline of the route to the next stop. */
    routeToNextPolyline?: string;
    transitLines?: string[];
    airQuality?: {
        aqi: number;
        category: string;
        dominantPollutant: string;
        color: string;
    } | null;
}

export interface FinalDay {
    day: number;
    date?: string;
    weekday?: string;
    theme: string;
    areaFocus: string;
    neighborhood?: string;
    neighborhoodDescription?: string;
    difficulty: 'high' | 'medium' | 'low';
    pace: string;
    activities: FinalActivity[];
    /** Verified lunch/dinner next to that day's stops. */
    meals?: { lunch: MealPick | null; dinner: MealPick | null };
    /** Travel legs between consecutive stops, in the trip's travel mode. */
    route?: { mode: 'WALK' | 'DRIVE' | 'TRANSIT'; legs: (DayRouteLeg | null)[] };
    /** Travel from the previous base city (first day in a new city). */
    arrival?: Transfer;
    transitBetweenActivities?: string;
    dayResources: any;
}

/** What the final verifier checked, with real counts (shown in the app instead of fixed badges). */
export interface QualityReport {
    checkedAt: string;
    destination: string;
    stops: number;
    verifiedStops: number;
    placeIdCoverage: number;
    wrongCountryStops: number;
    outOfAreaStops: number;
    closedAtTimeStops: number;
    duplicateStops: number;
    meals: number;
    mealsVerifiedOpen: number;
    mealsDropped: number;
    routeLegs: number;
    routeLegsWithTimes: number;
    replaced: { day: number; from: string; to: string; reason: string }[];
    dropped: { day: number; name: string; reason: string }[];
}

export interface BlackboardState {
    truthPool: any[];
    groundingSource: string;
    destination?: Pick<ResolvedDestination, 'placeId' | 'name' | 'label' | 'kind' | 'countryCode' | 'center' | 'viewport' | 'radiusKm'>;
    rejectedPlaces?: Record<string, number>;
    weather?: any;
    currency?: any;
    locationCoords?: { lat: number; lng: number };
    temporalAuditFixes?: string[];
    spatialDistanceSavedKm?: number;
    lastVerifiedAt: string;
}

export interface FinalItinerary {
    title: string;
    overview: string;
    bestTimeToVisit: string;
    whyThisPlan: string[];
    travelTips: string[];
    localCustoms: string[];
    safetyAdvice: string[];
    budgetTips: string[];
    realityCheck: any;
    days: FinalDay[];
    budgetBreakdown: any;
    flightInfo?: any;
    hotelInfo?: Hotel[];
    esgReport?: ESGReport;
    blackboardState?: BlackboardState;
    qualityReport?: QualityReport;
    _tokens?: any;
}

export interface ComposerInput {
    input: AgentInput;
    plan: PlanResult;
    research: ResearchResult;
    schedule: TripSchedule;
    experiences: ExperienceResult;
    flightAnalysis: FlightAnalysis;
    budgetCheck: BudgetResult;
    optimizedRoute: OptimizedRoute;
    sustainability: SustainabilityResult;
}

// ─── STREAMING ───────────────────────────────────────────────────────────────

export interface AgentLog {
    agent: string;
    durationMs: number;
    status: 'running' | 'success' | 'warning' | 'error' | 'skipped';
    details?: string;
    timestamp: string;
}

export type StreamEvent =
    | { event: 'log'; data: AgentLog }
    | { event: 'result'; data: any }
    | { event: 'error'; data: { message: string } };

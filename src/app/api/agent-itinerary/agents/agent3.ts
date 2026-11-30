/**
 * Agent 3: Research Agent
 * Real flights (Aviasales recent prices + optional Duffel live fares) and real hotels
 * (LiteAPI live rates) via src/lib/travel-search, with labelled estimates only when
 * no provider returns anything. Also live weather, currency rates, and verified
 * Google Places metadata + Air Quality (Thesis Section 3.4.3 & 4.6).
 */

import {
    googlePlaceDetails,
    openWeatherForecast,
    getCurrencyRates,
    googleGeocode,
} from '../tools';
import type { AgentInput, PlanResult, ResearchResult, Flight, Hotel, PlaceDetail } from '../types';
import { searchFlights, resolveAirport } from '@/lib/travel-search/flights';
import { searchHotels } from '@/lib/travel-search/hotels';
import { flightOptionToLegacy, hotelOptionToLegacy } from '@/lib/travel-search/legacy';
import { aviasalesSearchUrl, bookingSearchUrl, agodaSearchUrl } from '@/lib/travel-search/affiliate';
import { goLink } from '@/lib/travel-search/go-link';

// ─── Estimates (only when no provider returns real results) ─────────────────

function estimateFlightPrices(budget: string): [number, number, number] {
    const bands: Record<string, [number, number, number]> = {
        budget: [120, 220, 350],
        moderate: [200, 380, 580],
        luxury: [450, 800, 1400],
        custom: [200, 380, 580],
    };
    const [cheap, mid, prem] = bands[budget] || bands.moderate;
    return [cheap, mid, prem];
}

function estimateHotelPrices(budget: string): [number, number, number] {
    const perNight: Record<string, [number, number, number]> = {
        budget: [35, 65, 95],
        moderate: [90, 145, 220],
        luxury: [220, 390, 650],
        custom: [90, 145, 220],
    };
    const [cheap, mid, prem] = perNight[budget] || perNight.moderate;
    return [cheap, mid, prem];
}

export function buildFlightLinks(origin: string, destination: string, dep: string, ret?: string) {
    const depShort = dep.replace(/-/g, '');
    return {
        googleFlights: `https://www.google.com/travel/flights?q=Flights+from+${encodeURIComponent(origin)}+to+${encodeURIComponent(destination)}+on+${dep}`,
        skyscanner: `https://www.skyscanner.com/transport/flights/${origin.slice(0, 3).toLowerCase()}/${destination.slice(0, 3).toLowerCase()}/${depShort.slice(2)}/?adults=1`,
        kayak: `https://www.kayak.com/flights/${encodeURIComponent(origin)}-${encodeURIComponent(destination)}/${dep}${ret ? '/' + ret : ''}?sort=bestflight_a`,
    };
}

export function buildHotelLinks(destination: string, checkIn: string, checkOut: string) {
    const stay = { query: destination, checkIn, checkOut, adults: 2 };
    return {
        bookingCom: goLink(bookingSearchUrl(stay), 'trip-hotels'),
        agoda: goLink(agodaSearchUrl(stay), 'trip-hotels'),
        hotelscom: `https://www.hotels.com/search.do?q-destination=${encodeURIComponent(destination)}&q-check-in=${checkIn}&q-check-out=${checkOut}`,
        tripadvisor: `https://www.tripadvisor.com/Search?searchAll=true&q=${encodeURIComponent(destination)}+hotels`,
    };
}

/** Affiliate Aviasales search for the route when both ends resolve to airports, else Google Flights. */
function flightSearchLink(origin: string, destination: string, dep: string, ret?: string): string {
    const o = resolveAirport(origin);
    const d = resolveAirport(destination);
    if (o && d) {
        return goLink(aviasalesSearchUrl({ origin: o.code, destination: d.code, departDate: dep, returnDate: ret || null, adults: 1 }), 'trip-flights');
    }
    return buildFlightLinks(origin, destination, dep, ret).googleFlights;
}

export function generateSmartFlights(params: {
    origin: string;
    destination: string;
    departureDate: string;
    returnDate?: string;
    budget: string;
}): Flight[] {
    const { origin, destination, departureDate, returnDate, budget } = params;
    const [bp, vp, pp] = estimateFlightPrices(budget);
    const links = buildFlightLinks(origin, destination, departureDate, returnDate);
    const bookingUrl = flightSearchLink(origin, destination, departureDate, returnDate);
    const base = { from: origin, to: destination, date: departureDate, source: 'Market Estimate', isEstimate: true, bookingUrl, comparisonLinks: links };
    return [
        { ...base, id: `est_flt_budget_${departureDate}`, price: bp, airline: 'Economy fare (estimate)', tier: 'budget' },
        { ...base, id: `est_flt_value_${departureDate}`, price: vp, airline: 'Best-value fare (estimate)', tier: 'value' },
        { ...base, id: `est_flt_prem_${departureDate}`, price: pp, airline: 'Business fare (estimate)', cabin: 'Business Class', tier: 'premium' },
    ];
}

export function generateSmartHotels(params: {
    destination: string;
    checkIn: string;
    checkOut: string;
    nights: number;
    budget: string;
}): Hotel[] {
    const { destination, checkIn, checkOut, budget } = params;
    const [bp, mp, lp] = estimateHotelPrices(budget);
    const links = buildHotelLinks(destination, checkIn, checkOut);
    const city = destination.split(',')[0].trim();
    const base = { city, roomType: 'Typical double room, per night (estimate)', source: 'Market Estimate', isEstimate: true, bookingUrl: links.bookingCom, comparisonLinks: links };
    return [
        { ...base, id: `est_htl_budget_${city.toLowerCase()}`, name: `Budget stays in ${city}`, price: bp, tier: 'budget', tag: 'cheapest' },
        { ...base, id: `est_htl_mid_${city.toLowerCase()}`, name: `Mid-range hotels in ${city}`, price: mp, tier: 'mid-range', tag: 'best-value' },
        { ...base, id: `est_htl_lux_${city.toLowerCase()}`, name: `Luxury hotels in ${city}`, price: lp, tier: 'luxury', tag: 'best-rated', bookingUrl: links.agoda },
    ];
}

/** Real flights from the search engine; labelled estimates only when nothing comes back. */
export async function procureFlights(params: {
    originCity: string;
    destinationCity: string;
    departureDate: string;
    returnDate?: string;
    adults?: number;
    budget?: string;
    currency?: string;
}): Promise<Flight[]> {
    const { originCity, destinationCity, departureDate, returnDate, adults = 1, budget = 'moderate', currency = 'USD' } = params;
    try {
        const result = await searchFlights({
            origin: originCity,
            destination: destinationCity,
            departDate: departureDate,
            returnDate: returnDate || null,
            adults,
            currency,
            surface: 'trip-flights',
        });
        if (result.options.length) return result.options.slice(0, 12).map(flightOptionToLegacy);
    } catch (err: any) {
        console.warn('[Agent 3: Flights] search failed, using estimates:', err?.message || err);
    }
    return generateSmartFlights({ origin: originCity, destination: destinationCity, departureDate, returnDate, budget });
}

/** Real hotels from the search engine; labelled estimates only when nothing comes back. */
export async function procureHotels(params: {
    destinationCity: string;
    checkIn: string;
    checkOut: string;
    nights: number;
    adults?: number;
    budget?: string;
    currency?: string;
    placeId?: string | null;
    center?: { lat: number; lng: number } | null;
    countryCode?: string | null;
}): Promise<Hotel[]> {
    const { destinationCity, checkIn, checkOut, nights, adults = 2, budget = 'moderate', currency = 'USD' } = params;
    const city = destinationCity.split(',')[0].trim();
    try {
        const result = await searchHotels({
            destination: destinationCity,
            placeId: params.placeId,
            center: params.center,
            countryCode: params.countryCode,
            checkIn,
            checkOut,
            adults,
            currency,
            surface: 'trip-hotels',
        });
        if (result.options.length) return result.options.slice(0, 12).map((h) => hotelOptionToLegacy(h, city));
    } catch (err: any) {
        console.warn('[Agent 3: Hotels] search failed, using estimates:', err?.message || err);
    }
    return generateSmartHotels({ destination: destinationCity, checkIn, checkOut, nights, budget });
}

// ─── Main Agent ───────────────────────────────────────────────────────────────

export async function researchAgent(plan: PlanResult, input: AgentInput): Promise<ResearchResult> {
    console.log('[Agent 3: Research] Starting market & venue research...');

    if (!plan.plan.length) {
        return { flights: [], hotels: [], placeDetails: {}, error: 'missing_required_data', details: 'No plan provided' };
    }

    const placeDetails: Record<string, PlaceDetail> = {};
    const allCities = new Set(plan.plan.map((d) => d.city));
    // Every stop gets verified details (results are cached, so there is no cap).
    const allActivities = Array.from(new Set(plan.plan.flatMap((d) => d.activities)));

    const depDate = input.startDate || new Date(Date.now() + 14 * 86400_000).toISOString().split('T')[0];
    const checkOutDate =
        input.endDate ||
        new Date(new Date(`${depDate}T12:00:00Z`).getTime() + Math.max(1, input.days) * 86400_000)
            .toISOString()
            .split('T')[0];

    try {
        const originLabel = input.originCity?.trim() || 'HEL';
        const [flights, hotels, weather, currency, geoList] = await Promise.all([
            input.includeFlights
                ? procureFlights({
                      originCity: originLabel,
                      destinationCity: input.destination,
                      departureDate: depDate,
                      returnDate: checkOutDate,
                      budget: input.budget,
                      currency: input.currency || 'USD',
                  })
                : Promise.resolve(
                      generateSmartFlights({
                          origin: originLabel,
                          destination: input.destination,
                          departureDate: depDate,
                          returnDate: checkOutDate,
                          budget: input.budget,
                      })
                  ),
            input.includeHotels
                ? procureHotels({
                      destinationCity: input.destination,
                      checkIn: depDate,
                      checkOut: checkOutDate,
                      nights: Math.max(1, input.days - 1),
                      budget: input.budget,
                      currency: input.currency || 'USD',
                      placeId: input.resolvedDestination?.placeId,
                      center: input.resolvedDestination?.center,
                      countryCode: input.resolvedDestination?.countryCode,
                  })
                : Promise.resolve(
                      generateSmartHotels({
                          destination: input.destination,
                          checkIn: depDate,
                          checkOut: checkOutDate,
                          nights: Math.max(1, input.days - 1),
                          budget: input.budget,
                      })
                  ),
            openWeatherForecast(input.destination, input.resolvedDestination?.center).catch(() => null),
            getCurrencyRates(input.currency || 'USD').catch(() => null),
            input.resolvedDestination ? Promise.resolve(null) : googleGeocode(input.destination).catch(() => null),
        ]);

        // Build lookup map of known placeIds from Agent 1's Truth Pool to skip redundant searchText calls
        const knownPlaceIdMap = new Map<string, string>();
        for (const v of input.discoveredVenues || []) {
            if (v?.name && v?.placeId) {
                knownPlaceIdMap.set(String(v.name).toLowerCase().trim(), String(v.placeId));
            }
        }
        // The planner's own place IDs are authoritative.
        for (const day of plan.plan) {
            day.activities.forEach((name, i) => {
                const id = day.activityPlaceIds?.[i];
                if (id) knownPlaceIdMap.set(name.toLowerCase().trim(), id);
            });
        }

        // Fetch verified Google Places details + Air Quality in bounded parallel batches
        const activityCityMap: Record<string, string> = {};
        plan.plan.forEach((day) => {
            day.activities.forEach((act) => {
                activityCityMap[act] = day.city;
            });
        });

        const BATCH_SIZE = 10;
        for (let i = 0; i < allActivities.length; i += BATCH_SIZE) {
            const batch = allActivities.slice(i, i + BATCH_SIZE);
            await Promise.all(
                batch.map(async (activity) => {
                    const city = activityCityMap[activity] || input.destination;
                    const knownId = knownPlaceIdMap.get(activity.toLowerCase().trim());
                    const detail = await googlePlaceDetails(activity, city, knownId);
                    if (detail) {
                        placeDetails[activity] = detail as PlaceDetail;
                    }
                })
            );
        }

        const firstGeo = input.resolvedDestination
            ? input.resolvedDestination.center
            : Array.isArray(geoList) && geoList[0]
            ? { lat: geoList[0].lat, lng: geoList[0].lon }
            : undefined;

        console.log(
            `[Agent 3: Research] Found ${flights.length} flights, ${hotels.length} hotels, ${Object.keys(placeDetails).length} place details, weather=${Boolean(weather)}.`
        );

        return {
            flights,
            hotels,
            placeDetails,
            weather: weather || undefined,
            currency: currency || undefined,
            locationCoords: firstGeo,
            details: `Acquired market data for ${allCities.size} city/cities and ${Object.keys(placeDetails).length} verified venues.`,
        };
    } catch (error: any) {
        console.error('[Agent 3: Research] Failed:', error);
        return { flights: [], hotels: [], placeDetails: {}, error: 'research_failure', details: error.message };
    }
}

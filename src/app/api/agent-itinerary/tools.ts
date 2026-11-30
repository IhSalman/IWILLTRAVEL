/**
 * Agent Tool Definitions for Itinerary Generation
 * 
 * These tools wrap real APIs (Amadeus, Google Places) so the Gemini LLM
 * can call them during its reasoning loop to gather real-world data.
 */

// @ts-ignore — no types for amadeus package
import Amadeus from 'amadeus';
import axios from 'axios';
import { cityToIata } from '@/lib/airports';
export let amadeus: any;
if (process.env.AMADEUS_CLIENT_ID && process.env.AMADEUS_CLIENT_SECRET) {
    if (process.env.AMADEUS_CLIENT_ID === process.env.AMADEUS_CLIENT_SECRET) {
        console.warn('[Amadeus] WARNING: AMADEUS_CLIENT_ID and AMADEUS_CLIENT_SECRET are identical. This usually causes AuthenticationError.');
    }
    console.log('[Amadeus] Initializing client...');
    amadeus = new Amadeus({
        clientId: process.env.AMADEUS_CLIENT_ID,
        clientSecret: process.env.AMADEUS_CLIENT_SECRET,
        hostname: 'test', // 'test' or 'production'
    });
} else {
    console.warn('[Amadeus] Missing AMADEUS_CLIENT_ID or AMADEUS_CLIENT_SECRET.');
}

/**
 * Robustly parses Amadeus SDK errors (ResponseError, AuthenticationError, etc.)
 */
export function amadeusErrorHandler(err: any): string {
    if (!err) return 'Unknown Amadeus error';
    
    // 1. Check for specific code (e.g., 'AuthenticationError')
    const code = err.code || (err.constructor ? err.constructor.name : 'Error');
    
    // 2. Extract detail from description (often an array of API errors)
    let details = '';
    if (err.description && Array.isArray(err.description)) {
        details = err.description.map((d: any) => `${d.title}: ${d.detail}`).join(' | ');
    } else if (err.description) {
        details = String(err.description);
    } else if (err.response?.result?.errors) {
        details = err.response.result.errors.map((e: any) => e.detail).join(' | ');
    }
    
    return `[${code}] ${details || err.message || 'No details'}`;
}

import { cached, DAY_MS } from '@/utils/cache';
import { trackedFetch, trackCall, logApiCall } from '@/lib/usage/api-usage';
import { areaNameOf, countryCodeOf, localityOf } from '@/lib/geo/destination';
import type { Viewport } from '@/lib/geo/geo-gate';
import { searchFlights } from '@/lib/travel-search/flights';
import { searchHotels } from '@/lib/travel-search/hotels';
const GOOGLE_PLACES_KEY = process.env.GOOGLE_PLACES_API_KEY || '';
const OPENWEATHER_KEY = process.env.OPENWEATHER_API_KEY || '';
const FOURSQUARE_KEY = process.env.FOURSQUARE_API_KEY || '';
const KIWI_API_KEY = process.env.KIWI_API_KEY || '';
const RAPIDAPI_KEY = process.env.RAPIDAPI_KEY || '';

/**
 * Exponential backoff utility for robust API calls (as specified in thesis section 4.9)
 */
async function withRetry<T>(
    fn: () => Promise<T>,
    retries: number = 2,
    delay: number = 1000,
    context: string = 'API'
): Promise<T> {
    try {
        return await fn();
    } catch (err: any) {
        if (retries <= 0) throw err;
        console.warn(`[${context}] Error: ${err.message}. Retrying in ${delay}ms... (${retries} retries left)`);
        await new Promise(resolve => setTimeout(resolve, delay));
        return withRetry(fn, retries - 1, delay * 2, context);
    }
}

/**
 * Enhanced fetch with integrated retry logic for server errors and rate limits.
 */
async function fetchWithRetry(url: string, options?: RequestInit, retries: number = 2): Promise<Response> {
    return withRetry(async () => {
        const res = await trackedFetch(url, options);
        if (!res.ok) {
            // Retry on server errors (5xx) or rate limits (429)
            if (res.status >= 500 || res.status === 429) {
                throw new Error(`HTTP ${res.status}`);
            }
        }
        return res;
    }, retries, 1000, `Fetch ${new URL(url).hostname}`);
}

// ─── Google Geocoding API Helpers ─────────────────────────────────────────────
// Uses GOOGLE_PLACES_API_KEY — no extra key needed.
export async function googleGeocode(text: string) {
    if (!GOOGLE_PLACES_KEY) return null;
    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(text)}&key=${GOOGLE_PLACES_KEY}`;
    try {
        const res = await fetchWithRetry(url);
        const data = await res.json();
        if (data.status !== 'OK' || !data.results?.length) return null;
        return data.results.map((r: any) => {
            const comps = r.address_components || [];
            const get = (type: string) => comps.find((c: any) => c.types.includes(type))?.long_name || '';
            return {
                name: r.formatted_address,
                lat: r.geometry.location.lat,
                lon: r.geometry.location.lng,
                city: get('locality') || get('administrative_area_level_1'),
                country: get('country'),
                type: r.types?.[0] || 'address',
            };
        });
    } catch (err: any) {
        console.warn('[Geocoding API] Error:', err.message);
        return null;
    }
}

async function googleReverseGeocode(lat: number, lon: number) {
    if (!GOOGLE_PLACES_KEY) return null;
    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lon}&key=${GOOGLE_PLACES_KEY}`;
    try {
        const res = await fetchWithRetry(url);
        const data = await res.json();
        const result = data.results?.[0];
        if (!result) return null;
        const comps = result.address_components || [];
        const get = (type: string) => comps.find((c: any) => c.types.includes(type))?.long_name || '';
        return {
            formatted: result.formatted_address,
            city: get('locality') || get('administrative_area_level_1'),
            country: get('country'),
            postcode: get('postal_code'),
        };
    } catch (err: any) {
        console.warn('[Geocoding API] Reverse error:', err.message);
        return null;
    }
}


// ─── Google Weather API Helper ────────────────────────────────────────────────
// Uses GOOGLE_PLACES_API_KEY — no separate key needed.
// Returns a clean daily forecast summary for the AI composer agent.
export async function openWeatherForecast(city: string, coords?: { lat: number; lng: number }) {
    if (!GOOGLE_PLACES_KEY) return null;

    try {
        // Step 1: use the resolved destination's coordinates; geocode only as a fallback.
        let loc = coords ?? null;
        if (!loc) {
            const geoUrl = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(city)}&key=${GOOGLE_PLACES_KEY}`;
            const geoRes = await fetchWithRetry(geoUrl);
            const geoData = await geoRes.json();
            loc = geoData.results?.[0]?.geometry?.location ?? null;
            if (!loc) {
                console.warn('[Google Weather API] Geocoding failed for city:', city, 'Status:', geoData.status);
                return null;
            }
        }

        // Step 2: Call Google Weather API
        const wxUrl = `https://weather.googleapis.com/v1/forecast/days:lookup?key=${GOOGLE_PLACES_KEY}&location.latitude=${loc.lat}&location.longitude=${loc.lng}&days=7&pageSize=7`;
        const wxRes = await fetchWithRetry(wxUrl);
        if (!wxRes.ok) {
            const errText = await wxRes.text();
            console.warn('[Google Weather API] Failed:', wxRes.status, errText.substring(0, 200));
            return null;
        }
        const wxData = await wxRes.json();

        const daily: Record<string, any> = {};
        (wxData.forecastDays || wxData.dailyForecasts || []).forEach((day: any) => {
            const date = day.interval?.startTime?.split('T')[0] ||
                         day.forecastTime?.split('T')[0] ||
                         `day_${Object.keys(daily).length}`;
            daily[date] = {
                temp: day.maxTemp?.degrees ?? day.daytimeForecast?.temperature?.degrees ?? day.temperatureMax?.value ?? null,
                tempMin: day.minTemp?.degrees ?? day.temperatureMin?.value ?? null,
                weather: day.daytimeForecast?.weatherCondition?.description?.text ||
                         day.weatherCondition?.description?.text || 'Partly Cloudy',
                precipitation: day.daytimeForecast?.precipitationProbability ?? day.precipitationProbability ?? 0,
                humidity: day.daytimeForecast?.relativeHumidity ?? day.relativeHumidity ?? null,
                wind: day.daytimeForecast?.wind?.speed?.value ?? day.windSpeed?.value ?? null,
                uvIndex: day.maxUvIndex ?? day.uvIndex ?? null,
            };
        });
        return Object.keys(daily).length > 0 ? daily : null;
    } catch (err: any) {
        console.warn('[Google Weather API] Error:', err.message);
        return null;
    }
}

// ─── Air Quality API Helper ───────────────────────────────────────────────────
// Uses GOOGLE_PLACES_API_KEY — no separate key needed.
// Returns AQI index, category, and dominant pollutant for the location.
// Memoized by ~11km grid cell (0.1 deg) so 20 venues in one city only trigger 1 API call.
const aqiCache = new Map<string, { aqi: number; category: string; dominantPollutant: string; color: string }>();

export async function getAirQuality(lat: number, lng: number): Promise<{
    aqi: number;
    category: string;
    dominantPollutant: string;
    color: string;
} | null> {
    if (!GOOGLE_PLACES_KEY) return null; // no data → show nothing, never a made-up reading
    const cacheKey = `${lat.toFixed(1)},${lng.toFixed(1)}`;
    if (aqiCache.has(cacheKey)) {
        return aqiCache.get(cacheKey)!;
    }
    try {
        const url = 'https://airquality.googleapis.com/v1/currentConditions:lookup';
        const res = await fetchWithRetry(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': GOOGLE_PLACES_KEY,
            },
            body: JSON.stringify({
                location: { latitude: lat, longitude: lng },
                extraComputations: ['DOMINANT_POLLUTANT_CONCENTRATION', 'POLLUTANT_ADDITIONAL_INFO'],
                languageCode: 'en',
            }),
        });
        if (!res.ok) {
            return null; // no data → show nothing, never a made-up reading
        }
        const data = await res.json();
        const indexes = data.indexes || [];
        const uaqiIndex = indexes.find((i: any) => i.code === 'uaqi') || indexes[0];
        if (!uaqiIndex) {
            return null; // no data → show nothing, never a made-up reading
        }
        const result = {
            aqi: uaqiIndex.aqi || 0,
            category: uaqiIndex.category || 'Unknown',
            dominantPollutant: data.dominantPollutant || uaqiIndex.dominantPollutant || 'N/A',
            color: uaqiIndex.color
                ? `rgb(${Math.round((uaqiIndex.color.red || 0) * 255)},${Math.round((uaqiIndex.color.green || 0) * 255)},${Math.round((uaqiIndex.color.blue || 0) * 255)})`
                : '#4CAF50',
        };
        aqiCache.set(cacheKey, result);
        return result;
    } catch (err: any) {
        console.warn('[Air Quality API] Error:', err.message);
        return null; // no data → show nothing, never a made-up reading
    }
}



// ─── Foursquare Helpers ───
export async function foursquareSearch(query: string, near: string) {
    if (!FOURSQUARE_KEY) return null;
    const url = `https://api.foursquare.com/v3/places/search?query=${encodeURIComponent(query)}&near=${encodeURIComponent(near)}&limit=10&fields=name,location,rating,description,tel,website,photos,stats`;
    const res = await fetchWithRetry(url, {
        headers: { 'Authorization': FOURSQUARE_KEY, 'Accept': 'application/json' }
    });
    const data = await res.json();
    return (data.results || []).map((p: any) => ({
        name: p.name,
        address: p.location?.formatted_address,
        rating: (p.rating ? p.rating / 2 : null), // Foursquare is 0-10
        totalRatings: p.stats?.total_ratings || 0,
        distance: p.distance,
        categories: p.categories?.map((c: any) => c.name) || [],
    }));
}

// ─── Currency Helpers ───
export async function getCurrencyRates(base: string = 'USD') {
    // Using open.er-api.com as it truly requires no key for simple lookups
    const url = `https://open.er-api.com/v6/latest/${base.toUpperCase()}`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.result !== 'success') return null;
    return {
        base: data.base_code,
        rates: data.rates,
        lastUpdate: data.time_last_update_utc,
    };
}

// ─── Kiwi Tequila Flight Search ───
export async function kiwiSearchFlights(params: {
    flyFrom: string;      // city name or IATA
    flyTo: string;        // city name or IATA
    dateFrom: string;     // DD/MM/YYYY
    dateTo?: string;
    returnFrom?: string;
    returnTo?: string;
    adults?: number;
    curr?: string;        // currency code
    limit?: number;
}) {
    if (!KIWI_API_KEY) return null;

    const url = new URL('https://api.tequila.kiwi.com/v2/search');
    url.searchParams.set('fly_from', params.flyFrom);
    url.searchParams.set('fly_to', params.flyTo);
    url.searchParams.set('date_from', params.dateFrom);
    if (params.dateTo) url.searchParams.set('date_to', params.dateTo);
    if (params.returnFrom) url.searchParams.set('return_from', params.returnFrom);
    if (params.returnTo) url.searchParams.set('return_to', params.returnTo);
    url.searchParams.set('adults', String(params.adults || 1));
    url.searchParams.set('curr', params.curr || 'USD');
    url.searchParams.set('limit', String(params.limit || 10));
    url.searchParams.set('sort', 'price');
    url.searchParams.set('max_stopovers', '2');

    try {
        const res = await fetchWithRetry(url.toString(), {
            headers: { 'apikey': KIWI_API_KEY, 'Accept': 'application/json' },
        });
        if (!res.ok) {
            console.warn('[Kiwi Flights] API error:', res.status, await res.text().catch(() => ''));
            return null;
        }
        const data = await res.json();
        return (data.data || []).slice(0, 10).map((f: any) => {
            const route0 = f.route?.[0];
            return {
                from: f.cityFrom || route0?.cityFrom || params.flyFrom,
                to: f.cityTo || f.route?.slice(-1)?.[0]?.cityTo || params.flyTo,
                price: f.price || 0,
                date: params.dateFrom,
                airline: f.airlines?.join(', ') || route0?.airline || 'Multiple',
                duration: f.fly_duration || '',
                stops: Math.max(0, (f.route?.length || 1) - 1),
                departureTime: route0?.local_departure?.substring(11, 16) || '',
                arrivalTime: f.route?.slice(-1)?.[0]?.local_arrival?.substring(11, 16) || '',
                source: 'Kiwi',
                bookingUrl: f.deep_link || `https://www.kiwi.com/deep?from=${params.flyFrom}&to=${params.flyTo}`,
            };
        });
    } catch (err: any) {
        console.warn('[Kiwi Flights] Error:', err.message);
        return null;
    }
}

// ─── Kiwi Tequila Hotel Search ───
export async function kiwiSearchHotels(params: {
    cityName: string;
    checkIn: string;   // YYYY-MM-DD
    checkOut: string;  // YYYY-MM-DD
    adults?: number;
    curr?: string;
    limit?: number;
}) {
    if (!KIWI_API_KEY) return null;

    // Step 1: Resolve city to Kiwi location id
    const locUrl = `https://api.tequila.kiwi.com/locations/query?term=${encodeURIComponent(params.cityName)}&location_types=city&limit=1`;
    try {
        const locRes = await fetchWithRetry(locUrl, { headers: { 'apikey': KIWI_API_KEY } });
        if (!locRes.ok) return null;
        const locData = await locRes.json();
        const cityId = locData.locations?.[0]?.id;
        if (!cityId) return null;

        // Step 2: Search hotels
        const hotelUrl = new URL('https://api.tequila.kiwi.com/stays/search');
        hotelUrl.searchParams.set('location_id', cityId);
        hotelUrl.searchParams.set('checkin', params.checkIn);
        hotelUrl.searchParams.set('checkout', params.checkOut);
        hotelUrl.searchParams.set('adults', String(params.adults || 1));
        hotelUrl.searchParams.set('currency', params.curr || 'USD');
        hotelUrl.searchParams.set('limit', String(params.limit || 10));
        hotelUrl.searchParams.set('order_by', 'price');

        const res = await fetchWithRetry(hotelUrl.toString(), {
            headers: { 'apikey': KIWI_API_KEY, 'Accept': 'application/json' },
        });
        if (!res.ok) {
            console.warn('[Kiwi Hotels] API error:', res.status);
            return null;
        }
        const data = await res.json();
        return (data.results || data.data || []).slice(0, 10).map((h: any) => ({
            city: params.cityName,
            name: h.hotel_name || h.name || 'Hotel',
            price: h.price || h.price_raw || 0,
            rating: h.review_score ? h.review_score / 2 : (h.class || 0),
            roomType: h.room_name || 'Standard Room',
            source: 'Kiwi',
            bookingUrl: h.url || h.deep_link || '',
            stars: h.class || h.stars || 0,
            reviewScore: h.review_score || 0,
            location: h.address || h.district || '',
            amenities: [],
            imageUrl: h.main_photo_url || h.photo || '',
        }));
    } catch (err: any) {
        console.warn('[Kiwi Hotels] Error:', err.message);
        return null;
    }
}

// ─── IATA Code Resolution ───
// Converts a city name like "Paris" or "Kuopio" into the correct IATA code
const iataCache = new Map<string, string>();

export async function resolveIATACode(cityName: string): Promise<string> {
    const key = cityName.trim().toLowerCase();
    if (iataCache.has(key)) return iataCache.get(key)!;

    // Local OurAirports dataset: no network call. Amadeus self-service was shut down in July 2026,
    // so Amadeus is only tried (enterprise credentials) when the local data has no answer.
    const local = cityToIata(cityName);

    if (amadeus && !local) {
        try {
            const response = await trackCall<any>('amadeus', 'locations', () => amadeus.referenceData.locations.get({
                keyword: cityName.trim(),
                subType: 'CITY,AIRPORT',
                'page[limit]': 1,
            }));
            const topResult = response?.data?.[0];
            if (topResult) {
                const code = topResult.iataCode?.toUpperCase();
                if (code) {
                    iataCache.set(key, code);
                    console.log(`[IATA] Resolved "${cityName}" → ${code}`);
                    return code;
                }
            }
        } catch (err: any) {
            console.warn(`[IATA] Amadeus lookup failed for "${cityName}":`, amadeusErrorHandler(err));
        }
    }

    // Fallback: well-known city mappings
    const KNOWN: Record<string, string> = {
        'new york': 'NYC', 'los angeles': 'LAX', 'san francisco': 'SFO',
        'london': 'LON', 'paris': 'PAR', 'rome': 'ROM', 'milan': 'MIL',
        'tokyo': 'TYO', 'osaka': 'OSA', 'bangkok': 'BKK', 'singapore': 'SIN',
        'dubai': 'DXB', 'istanbul': 'IST', 'madrid': 'MAD', 'barcelona': 'BCN',
        'berlin': 'BER', 'munich': 'MUC', 'amsterdam': 'AMS', 'brussels': 'BRU',
        'vienna': 'VIE', 'prague': 'PRG', 'warsaw': 'WAW', 'budapest': 'BUD',
        'athens': 'ATH', 'lisbon': 'LIS', 'helsinki': 'HEL', 'stockholm': 'STO',
        'oslo': 'OSL', 'copenhagen': 'CPH', 'dublin': 'DUB', 'zurich': 'ZRH',
        'hong kong': 'HKG', 'seoul': 'SEL', 'beijing': 'PEK', 'shanghai': 'SHA',
        'mumbai': 'BOM', 'delhi': 'DEL', 'sydney': 'SYD', 'melbourne': 'MEL',
        'toronto': 'YTO', 'vancouver': 'YVR', 'montreal': 'YMQ',
        'cairo': 'CAI', 'johannesburg': 'JNB', 'nairobi': 'NBO',
        'mexico city': 'MEX', 'sao paulo': 'SAO', 'buenos aires': 'BUE',
        'kuopio': 'KUO',
    };

    // Metro codes (LON, PAR, NYC) cover every airport in a city, so they win for fare searches.
    const fallback = KNOWN[key] || local || cityName.trim().substring(0, 3).toUpperCase();
    iataCache.set(key, fallback);
    console.log(`[IATA] Fallback for "${cityName}" → ${fallback}`);
    return fallback;
}

// ─── Google Places API (New) Helper Functions ──────────────────────────────────
// Uses the modern Places API (New) with POST + FieldMask for cost efficiency.
// Exported for direct use by agents (bypassing Gemini function calling)

/**
 * Text Search using Places API (New)
 * POST https://places.googleapis.com/v1/places:searchText
 * Only pays for the specific fields requested via X-Goog-FieldMask header.
 */
/** Cached Places text search (14 days): venue lists change slowly and each call is billed. */
export async function googleTextSearch(query: string) {
    if (!GOOGLE_PLACES_KEY) return null;
    const key = `gts:v1:${query.trim().toLowerCase()}`;
    return cached(key, 14 * DAY_MS, () => googleTextSearchUncached(query), { provider: 'google', endpoint: 'places.searchText' });
}

async function googleTextSearchUncached(query: string) {
    const fieldMask = [
        'places.id',
        'places.displayName',
        'places.formattedAddress',
        'places.location',
        'places.rating',
        'places.userRatingCount',
        'places.priceLevel',
        'places.primaryType',
        'places.currentOpeningHours.openNow',
    ].join(',');

    try {
        const res = await fetchWithRetry('https://places.googleapis.com/v1/places:searchText', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': GOOGLE_PLACES_KEY,
                'X-Goog-FieldMask': fieldMask,
            },
            body: JSON.stringify({ textQuery: query, languageCode: 'en', maxResultCount: 8 }),
        });
        if (!res.ok) {
            console.warn('[Places API New] Text search failed:', res.status);
            return null;
        }
        const data = await res.json();
        return (data.places || []).map((p: any) => ({
            placeId: p.id || undefined,
            name: p.displayName?.text || '',
            address: p.formattedAddress || '',
            rating: p.rating || 0,
            totalRatings: p.userRatingCount || 0,
            priceLevel: p.priceLevel?.replace('PRICE_LEVEL_', '').toLowerCase() || null,
            types: p.primaryType ? [p.primaryType.replace(/_/g, ' ')] : [],
            openNow: p.currentOpeningHours?.openNow ?? null,
            lat: p.location?.latitude,
            lng: p.location?.longitude,
        }));
    } catch (err: any) {
        console.warn('[Places API New] Text search error:', err.message);
        return null;
    }
}

// ─── Geofenced Text Search (verified itinerary pipeline) ─────────────────────

export interface AreaSearchParams {
    textQuery: string;
    /** Results must fall inside this rectangle (Places `locationRestriction`). */
    rect: Viewport;
    /** ISO country code, used for address formatting and ranking. */
    regionCode?: string;
    /** A Places "Table A" type; dropped automatically if Google rejects it. */
    includedType?: string;
    /** 0–5 in 0.5 steps; finer floors are applied by the caller. */
    minRating?: number;
    /** e.g. ['PRICE_LEVEL_INEXPENSIVE', 'PRICE_LEVEL_MODERATE']. */
    priceLevels?: string[];
    /** Results per page, max 20. */
    pageSize?: number;
    /** Pages to fetch (each one is billed), 1–3. */
    pages?: number;
}

export interface AreaPlace {
    placeId: string;
    name: string;
    address: string;
    lat: number;
    lng: number;
    rating: number;
    totalRatings: number;
    priceLevel: string | null;
    primaryType: string | null;
    types: string[];
    countryCode: string;
    locality: string;
    area: string;
    businessStatus: string | null;
    googleMapsUri: string | null;
    source: 'google_places' | 'osm';
}

const AREA_FIELD_MASK = [
    'places.id',
    'places.displayName',
    'places.formattedAddress',
    'places.location',
    'places.rating',
    'places.userRatingCount',
    'places.priceLevel',
    'places.primaryType',
    'places.types',
    'places.addressComponents',
    'places.businessStatus',
    'places.googleMapsUri',
    'nextPageToken',
].join(',');

export function toAreaPlace(p: any): AreaPlace | null {
    const lat = p?.location?.latitude;
    const lng = p?.location?.longitude;
    if (!p?.id || typeof lat !== 'number' || typeof lng !== 'number') return null;
    return {
        placeId: p.id,
        name: p.displayName?.text || '',
        address: p.formattedAddress || '',
        lat,
        lng,
        rating: p.rating || 0,
        totalRatings: p.userRatingCount || 0,
        priceLevel: p.priceLevel ? String(p.priceLevel).replace('PRICE_LEVEL_', '').toLowerCase() : null,
        primaryType: p.primaryType || null,
        types: Array.isArray(p.types) ? p.types : [],
        countryCode: countryCodeOf(p.addressComponents),
        locality: localityOf(p.addressComponents),
        area: areaNameOf(p.addressComponents),
        businessStatus: p.businessStatus || null,
        googleMapsUri: p.googleMapsUri || null,
        source: 'google_places',
    };
}

async function areaSearchPage(params: AreaSearchParams, pageToken?: string, withType = true): Promise<{ places: AreaPlace[]; next?: string; typeRejected?: boolean } | null> {
    const body: Record<string, unknown> = {
        textQuery: params.textQuery,
        languageCode: 'en',
        pageSize: Math.min(20, Math.max(1, params.pageSize ?? 20)),
        locationRestriction: {
            rectangle: {
                low: { latitude: params.rect.low.lat, longitude: params.rect.low.lng },
                high: { latitude: params.rect.high.lat, longitude: params.rect.high.lng },
            },
        },
    };
    if (params.regionCode) body.regionCode = params.regionCode.toLowerCase();
    if (withType && params.includedType) body.includedType = params.includedType;
    if (params.minRating) body.minRating = Math.floor(params.minRating * 2) / 2;
    if (params.priceLevels?.length) body.priceLevels = params.priceLevels;
    if (pageToken) body.pageToken = pageToken;

    const res = await fetchWithRetry('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': GOOGLE_PLACES_KEY, 'X-Goog-FieldMask': AREA_FIELD_MASK },
        body: JSON.stringify(body),
    });
    if (res.status === 400 && withType && params.includedType) return { places: [], typeRejected: true };
    if (!res.ok) {
        console.warn('[Places API New] Area search failed:', res.status, params.textQuery);
        return null;
    }
    const data = await res.json();
    return {
        places: (data.places || []).map(toAreaPlace).filter((p: AreaPlace | null): p is AreaPlace => !!p && !!p.name),
        next: data.nextPageToken || undefined,
    };
}

async function searchPlacesInAreaUncached(params: AreaSearchParams): Promise<AreaPlace[] | null> {
    try {
        let withType = true;
        let page = await areaSearchPage(params, undefined, withType);
        if (page?.typeRejected) {
            console.warn(`[Places API New] includedType "${params.includedType}" rejected; retrying without it.`);
            withType = false;
            page = await areaSearchPage(params, undefined, withType);
        }
        if (!page) return null;
        const out = [...page.places];
        let next = page.next;
        for (let i = 1; i < Math.min(3, params.pages ?? 1) && next; i++) {
            const more = await areaSearchPage(params, next, withType);
            if (!more) break;
            out.push(...more.places);
            next = more.next;
        }
        return out;
    } catch (err: any) {
        console.warn('[Places API New] Area search error:', err.message);
        return null;
    }
}

/**
 * Text search that can only return places inside `rect`. Cached 14 days.
 * Results still go through the Geo-Gate: the rectangle is coarse and does not
 * check the country, opening status or place type.
 */
export async function searchPlacesInArea(params: AreaSearchParams): Promise<AreaPlace[]> {
    if (!GOOGLE_PLACES_KEY) return [];
    const r = (n: number) => n.toFixed(3);
    const key = [
        'gts:v2',
        params.textQuery.trim().toLowerCase(),
        `${r(params.rect.low.lat)},${r(params.rect.low.lng)},${r(params.rect.high.lat)},${r(params.rect.high.lng)}`,
        params.regionCode || '',
        params.includedType || '',
        params.minRating || '',
        (params.priceLevels || []).join('|'),
        params.pageSize || 20,
        params.pages || 1,
    ].join(':');
    return (await cached(key, 14 * DAY_MS, () => searchPlacesInAreaUncached(params), { provider: 'google', endpoint: 'places.searchText' })) || [];
}

// ─── Restaurants near a stop (meal planning) ────────────────────────────────

export interface RestaurantPlace extends AreaPlace {
    /** Regular weekly hours ("Monday: 12:00 – 4:00 PM"). */
    openingHours: string[];
    servesLunch: boolean | null;
    servesDinner: boolean | null;
    servesVegetarianFood: boolean | null;
}

const RESTAURANT_FIELDS = [
    'id', 'displayName', 'formattedAddress', 'location', 'rating', 'userRatingCount', 'priceLevel',
    'primaryType', 'types', 'addressComponents', 'businessStatus', 'googleMapsUri',
    'regularOpeningHours', 'servesLunch', 'servesDinner', 'servesVegetarianFood',
];

function toRestaurant(p: any): RestaurantPlace | null {
    const base = toAreaPlace(p);
    if (!base || !base.name) return null;
    const bool = (x: unknown) => (typeof x === 'boolean' ? x : null);
    return {
        ...base,
        openingHours: p.regularOpeningHours?.weekdayDescriptions || [],
        servesLunch: bool(p.servesLunch),
        servesDinner: bool(p.servesDinner),
        servesVegetarianFood: bool(p.servesVegetarianFood),
    };
}

async function restaurantsNearbyUncached(lat: number, lng: number, radiusM: number): Promise<RestaurantPlace[] | null> {
    try {
        const res = await fetchWithRetry('https://places.googleapis.com/v1/places:searchNearby', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': GOOGLE_PLACES_KEY,
                'X-Goog-FieldMask': RESTAURANT_FIELDS.map((f) => `places.${f}`).join(','),
            },
            body: JSON.stringify({
                includedTypes: ['restaurant'],
                maxResultCount: 20,
                rankPreference: 'POPULARITY',
                languageCode: 'en',
                locationRestriction: { circle: { center: { latitude: lat, longitude: lng }, radius: radiusM } },
            }),
        });
        if (!res.ok) {
            console.warn('[Places API New] Restaurant nearby search failed:', res.status);
            return null;
        }
        const data = await res.json();
        return (data.places || []).map(toRestaurant).filter((p: RestaurantPlace | null): p is RestaurantPlace => !!p);
    } catch (err: any) {
        console.warn('[Places API New] Restaurant nearby search error:', err.message);
        return null;
    }
}

/** Popular restaurants within `radiusM` of a point. Cached 14 days per ~100 m cell. */
export async function restaurantsNearby(lat: number, lng: number, radiusM: number): Promise<RestaurantPlace[]> {
    if (!GOOGLE_PLACES_KEY) return [];
    const key = `rnb:v1:${lat.toFixed(3)},${lng.toFixed(3)}:${Math.round(radiusM)}`;
    return (await cached(key, 14 * DAY_MS, () => restaurantsNearbyUncached(lat, lng, radiusM), { provider: 'google', endpoint: 'places.searchNearby.atmosphere' })) || [];
}

async function restaurantsByTextUncached(query: string, rect: Viewport): Promise<RestaurantPlace[] | null> {
    try {
        const res = await fetchWithRetry('https://places.googleapis.com/v1/places:searchText', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': GOOGLE_PLACES_KEY,
                'X-Goog-FieldMask': RESTAURANT_FIELDS.map((f) => `places.${f}`).join(','),
            },
            body: JSON.stringify({
                textQuery: query,
                languageCode: 'en',
                pageSize: 20,
                locationRestriction: {
                    rectangle: {
                        low: { latitude: rect.low.lat, longitude: rect.low.lng },
                        high: { latitude: rect.high.lat, longitude: rect.high.lng },
                    },
                },
            }),
        });
        if (!res.ok) {
            console.warn('[Places API New] Restaurant text search failed:', res.status, query);
            return null;
        }
        const data = await res.json();
        return (data.places || []).map(toRestaurant).filter((p: RestaurantPlace | null): p is RestaurantPlace => !!p);
    } catch (err: any) {
        console.warn('[Places API New] Restaurant text search error:', err.message);
        return null;
    }
}

/** Restaurants matching a query (e.g. "halal restaurant") inside a box. Cached 14 days. */
export async function restaurantsByText(query: string, rect: Viewport): Promise<RestaurantPlace[]> {
    if (!GOOGLE_PLACES_KEY) return [];
    const r = (n: number) => n.toFixed(3);
    const key = `rts:v1:${query.toLowerCase()}:${r(rect.low.lat)},${r(rect.low.lng)},${r(rect.high.lat)},${r(rect.high.lng)}`;
    return (await cached(key, 14 * DAY_MS, () => restaurantsByTextUncached(query, rect), { provider: 'google', endpoint: 'places.searchText.atmosphere' })) || [];
}

/**
 * Nearby Search using Places API (New)
 * POST https://places.googleapis.com/v1/places:searchNearby
 */
/** Cached Places nearby search (14 days), keyed by ~100 m grid cell. */
export async function googleNearbySearch(lat: number, lng: number, type: string, keyword?: string) {
    if (!GOOGLE_PLACES_KEY) return [];
    const key = `gns:v1:${lat.toFixed(3)},${lng.toFixed(3)}:${type}:${(keyword || '').toLowerCase()}`;
    return cached(key, 14 * DAY_MS, () => googleNearbySearchUncached(lat, lng, type, keyword), { provider: 'google', endpoint: 'places.searchNearby' });
}

async function googleNearbySearchUncached(lat: number, lng: number, type: string, keyword?: string) {
    const fieldMask = [
        'places.id',
        'places.displayName',
        'places.formattedAddress',
        'places.location',
        'places.rating',
        'places.userRatingCount',
        'places.priceLevel',
        'places.primaryType',
    ].join(',');

    // Build included types — keyword maps to a type if present
    const includedTypes = keyword ? [keyword.toLowerCase().replace(/\s+/g, '_')] : [type];

    try {
        const res = await fetchWithRetry('https://places.googleapis.com/v1/places:searchNearby', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': GOOGLE_PLACES_KEY,
                'X-Goog-FieldMask': fieldMask,
            },
            body: JSON.stringify({
                includedTypes,
                maxResultCount: 8,
                locationRestriction: {
                    circle: {
                        center: { latitude: lat, longitude: lng },
                        radius: 5000,
                    },
                },
                rankPreference: 'POPULARITY',
            }),
        });
        if (!res.ok) return [];
        const data = await res.json();
        return (data.places || []).map((p: any) => ({
            name: p.displayName?.text || '',
            rating: p.rating || 0,
            totalRatings: p.userRatingCount || 0,
            priceLevel: p.priceLevel?.replace('PRICE_LEVEL_', '').toLowerCase() || null,
            address: p.formattedAddress || '',
            lat: p.location?.latitude,
            lng: p.location?.longitude,
        }));
    } catch (err: any) {
        console.warn('[Places API New] Nearby search error:', err.message);
        return [];
    }
}

/**
 * Place Details using Places API (New), cached for 3 days (opening hours can change).
 * Two-step on a miss: Text Search to find the Place ID (skipped when known) → Details.
 * Live-only fields are never served from cache: air quality is looked up fresh
 * (memoised per ~11 km cell) and "open now" is dropped, since it is meaningless
 * for a future trip day.
 */
export async function googlePlaceDetails(placeName: string, city: string, knownPlaceId?: string, area?: Viewport) {
    if (!GOOGLE_PLACES_KEY) {
        console.error('[Places] GOOGLE_PLACES_API_KEY is missing — place details unavailable');
        return null;
    }
    const validId = knownPlaceId && !knownPlaceId.startsWith('osm_') ? knownPlaceId : null;
    const areaKey = area ? `${area.low.lat.toFixed(2)},${area.low.lng.toFixed(2)},${area.high.lat.toFixed(2)},${area.high.lng.toFixed(2)}` : '';
    const key = validId
        ? `gpd:v2:id:${validId}`
        : `gpd:v2:q:${placeName.trim().toLowerCase()}|${city.trim().toLowerCase()}|${areaKey}`;

    const detail = await cached(key, 3 * DAY_MS, () => googlePlaceDetailsUncached(placeName, city, knownPlaceId, area), { provider: 'google', endpoint: 'places.details.atmosphere' });
    if (!detail) return null;

    const airQuality = detail.lat && detail.lng ? await getAirQuality(detail.lat, detail.lng) : null;
    return { ...detail, isOpenNow: null, ...(airQuality ? { airQuality } : {}) };
}

async function googlePlaceDetailsUncached(placeName: string, city: string, knownPlaceId?: string, area?: Viewport) {
    if (!GOOGLE_PLACES_KEY) {
        // No key → no verified data. Never fabricate ratings, hours or air quality.
        console.error('[Places] GOOGLE_PLACES_API_KEY is missing — place details unavailable');
        return null;
    }

    // Step 1: Use knownPlaceId from Agent 1 Truth Pool if available, otherwise Text Search
    const searchFieldMask = 'places.id,places.displayName,places.location';
    let placeId: string | null = (knownPlaceId && !knownPlaceId.startsWith('osm_')) ? knownPlaceId : null;
    let displayName = placeName;
    let location: { latitude: number; longitude: number } | null = null;

    if (!placeId) {
        try {
            const searchRes = await fetchWithRetry('https://places.googleapis.com/v1/places:searchText', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Goog-Api-Key': GOOGLE_PLACES_KEY,
                    'X-Goog-FieldMask': searchFieldMask,
                },
                // Name lookups stay inside the trip's area when one is known.
                body: JSON.stringify({
                    textQuery: `${placeName} in ${city}`,
                    pageSize: 1,
                    ...(area
                        ? {
                              locationRestriction: {
                                  rectangle: {
                                      low: { latitude: area.low.lat, longitude: area.low.lng },
                                      high: { latitude: area.high.lat, longitude: area.high.lng },
                                  },
                              },
                          }
                        : {}),
                }),
            });
            if (!searchRes.ok) return null;
            const searchData = await searchRes.json();
            const firstPlace = searchData.places?.[0];
            if (!firstPlace) return null;
            placeId = firstPlace.id;
            displayName = firstPlace.displayName?.text || placeName;
            location = firstPlace.location || null;
        } catch (err: any) {
            console.warn('[Places API New] Step 1 search failed:', err.message);
            return null;
        }
    }

    if (!placeId) return null;

    // Step 2: Get Place Details by ID with comprehensive FieldMask
    const detailFieldMask = [
        'id',
        'displayName',
        'formattedAddress',
        'location',
        'rating',
        'userRatingCount',
        'editorialSummary',
        'photos',
        'reviews',
        'currentOpeningHours',
        'regularOpeningHours',
        'priceLevel',
        'primaryType',
        'types',
        'nationalPhoneNumber',
        'websiteUri',
        'accessibilityOptions',
        'businessStatus',
        'googleMapsUri',
        'addressComponents',
    ].join(',');

    try {
        const detailRes = await fetchWithRetry(`https://places.googleapis.com/v1/places/${placeId}`, {
            headers: {
                'X-Goog-Api-Key': GOOGLE_PLACES_KEY,
                'X-Goog-FieldMask': detailFieldMask,
            },
        });
        if (!detailRes.ok) return null;
        const place = await detailRes.json();

        // Build photo URL from first photo using Places API (New) media endpoint
        let photoUrl: string | null = null;
        if (place.photos?.length > 0) {
            const photoName = place.photos[0].name; // e.g. 'places/{id}/photos/{ref}'
            // Served via our proxy so the API key never reaches the browser or saved itineraries.
            photoUrl = `/api/place-photo?name=${encodeURIComponent(photoName)}&w=1200`;
        }

        // Reviews in Places API (New) format
        const topReviews = (place.reviews || []).slice(0, 3).map((r: any) => ({
            author: r.authorAttribution?.displayName || 'Anonymous',
            rating: r.rating || 0,
            text: (r.text?.text || r.originalText?.text || '').substring(0, 250),
            timeAgo: r.relativePublishTimeDescription || '',
        }));

        const lat = place.location?.latitude ?? location?.latitude;
        const lng = place.location?.longitude ?? location?.longitude;
        const formattedAddress = place.formattedAddress || `${placeName}, ${city}`;

        const access = place.accessibilityOptions || {};
        return {
            placeId: place.id || placeId,
            name: place.displayName?.text || displayName,
            address: formattedAddress,
            rating: place.rating || 0,
            totalRatings: place.userRatingCount || 0,
            summary: place.editorialSummary?.text || '',
            photoUrl,
            photoCount: place.photos?.length || 0,
            // Regular weekly hours suit future trip dates; the next-7-days version
            // (with holiday exceptions) is kept separately for trips starting soon.
            openingHours: place.regularOpeningHours?.weekdayDescriptions || place.currentOpeningHours?.weekdayDescriptions || [],
            openingHoursNext7Days: place.currentOpeningHours?.weekdayDescriptions || [],
            isOpenNow: place.currentOpeningHours?.openNow ?? null,
            priceLevel: place.priceLevel?.replace('PRICE_LEVEL_', '') || null,
            primaryType: place.primaryType || null,
            types: (place.types || []).slice(0, 4).map((t: string) => t.replace(/_/g, ' ')),
            topReviews,
            lat,
            lng,
            businessStatus: place.businessStatus || null,
            googleMapsUri: place.googleMapsUri || null,
            countryCode: countryCodeOf(place.addressComponents),
            locality: localityOf(place.addressComponents),
            wheelchairAccessibleEntrance: typeof access.wheelchairAccessibleEntrance === 'boolean' ? access.wheelchairAccessibleEntrance : null,
            websiteUri: place.websiteUri || null,
        };
    } catch (err: any) {
        console.warn('[Places API New] Details fetch failed:', err.message);
        return null;
    }
}

/**
 * Calculate travel time between two points using Routes API (New)
 * POST https://routes.googleapis.com/directions/v2:computeRoutes
 * Returns duration in minutes for walking, driving, and transit modes.
 */
export async function calculateTravelTime(params: {
    originLat: number;
    originLng: number;
    destinationLat: number;
    destinationLng: number;
    travelMode?: 'WALK' | 'DRIVE' | 'TRANSIT' | 'BICYCLE';
}): Promise<{ minutes: number; distanceKm: number; mode: string } | null> {
    if (!GOOGLE_PLACES_KEY) return null;
    const mode = params.travelMode || 'WALK';
    const r = (n: number) => n.toFixed(4); // ~11 m
    const key = `route:v1:${mode}:${r(params.originLat)},${r(params.originLng)}>${r(params.destinationLat)},${r(params.destinationLng)}`;
    // Walking/cycling/transit times are stable; driving depends on traffic.
    const ttl = mode === 'DRIVE' ? 7 * DAY_MS : 30 * DAY_MS;
    return cached(key, ttl, () => calculateTravelTimeUncached(params, mode), { provider: 'google', endpoint: 'routes.computeRoutes' });
}

async function calculateTravelTimeUncached(
    params: { originLat: number; originLng: number; destinationLat: number; destinationLng: number },
    mode: string
): Promise<{ minutes: number; distanceKm: number; mode: string } | null> {
    try {
        const res = await trackedFetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': GOOGLE_PLACES_KEY,
                'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters',
            },
            body: JSON.stringify({
                origin: { location: { latLng: { latitude: params.originLat, longitude: params.originLng } } },
                destination: { location: { latLng: { latitude: params.destinationLat, longitude: params.destinationLng } } },
                travelMode: mode,
                routingPreference: mode === 'DRIVE' ? 'TRAFFIC_AWARE' : undefined,
                computeAlternativeRoutes: false,
                languageCode: 'en-US',
            }),
        });
        if (!res.ok) return null;
        const data = await res.json();
        const route = data.routes?.[0];
        if (!route) return null;
        // Duration is a string like '1234s'
        const seconds = parseInt(route.duration?.replace('s', '') || '0', 10);
        const distanceKm = (route.distanceMeters || 0) / 1000;
        return { minutes: Math.round(seconds / 60), distanceKm: Math.round(distanceKm * 10) / 10, mode };
    } catch (err: any) {
        console.warn('[Routes API] Travel time error:', err.message);
        return null;
    }
}

// ─── Day routes with drawable lines (verified itinerary map) ─────────────────

export type RouteMode = 'WALK' | 'DRIVE' | 'TRANSIT';

export interface RouteStop {
    placeId: string;
    lat: number;
    lng: number;
}

export interface ComputedLeg {
    fromPlaceId: string;
    toPlaceId: string;
    mode: RouteMode;
    minutes: number;
    distanceKm: number;
    polyline?: string;
    transitLines?: string[];
}

const ROUTE_LEG_FIELDS = 'routes.legs.duration,routes.legs.distanceMeters,routes.legs.polyline.encodedPolyline';
const TRANSIT_LEG_FIELDS = `${ROUTE_LEG_FIELDS},routes.legs.steps.travelMode,routes.legs.steps.transitDetails.transitLine.nameShort,routes.legs.steps.transitDetails.transitLine.name,routes.legs.steps.transitDetails.transitLine.vehicle.type`;
const wp = (s: RouteStop) => ({ location: { latLng: { latitude: s.lat, longitude: s.lng } } });
const secs = (d?: string) => parseInt(String(d || '0').replace('s', ''), 10) || 0;

async function routeLegsUncached(stops: RouteStop[], mode: RouteMode): Promise<Omit<ComputedLeg, 'fromPlaceId' | 'toPlaceId'>[] | null> {
    try {
        const res = await trackedFetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Goog-Api-Key': GOOGLE_PLACES_KEY,
                'X-Goog-FieldMask': mode === 'TRANSIT' ? TRANSIT_LEG_FIELDS : ROUTE_LEG_FIELDS,
            },
            body: JSON.stringify({
                origin: wp(stops[0]),
                destination: wp(stops[stops.length - 1]),
                ...(stops.length > 2 ? { intermediates: stops.slice(1, -1).map(wp) } : {}),
                travelMode: mode,
                // Trips are in the future: today's traffic is irrelevant (and costs more).
                ...(mode === 'DRIVE' ? { routingPreference: 'TRAFFIC_UNAWARE' } : {}),
                polylineQuality: 'HIGH_QUALITY',
                computeAlternativeRoutes: false,
                languageCode: 'en-US',
            }),
        });
        if (!res.ok) return null;
        const data = await res.json();
        const legs = data.routes?.[0]?.legs;
        if (!Array.isArray(legs) || legs.length !== stops.length - 1) return null;
        return legs.map((leg: any) => {
            const lines: string[] = Array.from(
                new Set(
                    (leg.steps || [])
                        .map((st: any) => st.transitDetails?.transitLine)
                        .filter(Boolean)
                        .map((l: any) => [l.vehicle?.type ? String(l.vehicle.type).replace(/_/g, ' ').toLowerCase() : '', l.nameShort || l.name].filter(Boolean).join(' ')),
                ),
            );
            return {
                mode,
                minutes: Math.max(1, Math.round(secs(leg.duration) / 60)),
                distanceKm: Math.round(((leg.distanceMeters || 0) / 1000) * 10) / 10,
                polyline: leg.polyline?.encodedPolyline || undefined,
                ...(lines.length ? { transitLines: lines } : {}),
            };
        });
    } catch (err: any) {
        console.warn('[Routes API] Day route error:', err.message);
        return null;
    }
}

/** Legs between consecutive stops for one call (walk/drive with waypoints, or a single transit leg). Cached 30 days. */
async function routeLegs(stops: RouteStop[], mode: RouteMode) {
    const r = (n: number) => n.toFixed(4);
    const key = `route:v2:${mode}:${stops.map((s) => `${r(s.lat)},${r(s.lng)}`).join('>')}`;
    return cached(key, 30 * DAY_MS, () => routeLegsUncached(stops, mode), { provider: 'google', endpoint: 'routes.computeRoutes' });
}

/**
 * Real routes for a day's stops in the trip's travel mode, with an encoded
 * polyline per leg so the map draws exactly the route the times came from.
 * - WALK / DRIVE: one request per day (up to 10 waypoints per request).
 * - TRANSIT: one request per leg (transit does not support waypoints); legs
 *   under 1 km are walked instead.
 * Returns one entry per leg; null where Google had no route.
 */
export async function computeDayRoute(stops: RouteStop[], mode: RouteMode): Promise<(ComputedLeg | null)[]> {
    if (!GOOGLE_PLACES_KEY || stops.length < 2) return [];
    const out: (ComputedLeg | null)[] = new Array(stops.length - 1).fill(null);
    const tag = (i: number, leg: Omit<ComputedLeg, 'fromPlaceId' | 'toPlaceId'>): ComputedLeg => ({
        fromPlaceId: stops[i].placeId,
        toPlaceId: stops[i + 1].placeId,
        ...leg,
    });

    if (mode === 'TRANSIT') {
        await Promise.all(
            out.map(async (_, i) => {
                const a = stops[i];
                const b = stops[i + 1];
                const crowKm = haversineKmPlain(a, b);
                const legMode: RouteMode = crowKm < 1 ? 'WALK' : 'TRANSIT';
                let legs = await routeLegs([a, b], legMode);
                if (!legs && legMode === 'TRANSIT') legs = await routeLegs([a, b], 'WALK'); // no transit option: walk it
                if (legs?.[0]) out[i] = tag(i, legs[0]);
            }),
        );
        return out;
    }

    // Chunks of up to 12 stops (10 intermediates) sharing their end points.
    const CHUNK = 12;
    const jobs: Promise<void>[] = [];
    for (let start = 0; start < stops.length - 1; start += CHUNK - 1) {
        const chunk = stops.slice(start, start + CHUNK);
        jobs.push(
            (async () => {
                const legs = await routeLegs(chunk, mode);
                legs?.forEach((leg, j) => {
                    out[start + j] = tag(start + j, leg);
                });
            })(),
        );
    }
    await Promise.all(jobs);
    return out;
}

function haversineKmPlain(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
    const R = 6371;
    const dLat = ((b.lat - a.lat) * Math.PI) / 180;
    const dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
}

// ─── Tool Declarations for Gemini Function Calling ───
// These map directly to Google Generative AI's functionDeclaration format

export const toolDeclarations = [
    {
        name: 'searchPlaces',
        description: 'Search Google Maps for real restaurants, attractions, museums, parks, cafes, bars, or any POI in a city. Returns real names, ratings, addresses.',
        parameters: {
            type: 'object' as const,
            properties: {
                query: { type: 'string' as const, description: 'e.g. "best restaurants in Helsinki" or "museums in Tampere"' },
            },
            required: ['query'],
        },
    },
    {
        name: 'getNearbyPlaces',
        description: 'Find nearby POIs around a lat/lng. Good for discovering things near a hotel or specific spot.',
        parameters: {
            type: 'object' as const,
            properties: {
                lat: { type: 'number' as const, description: 'Latitude' },
                lng: { type: 'number' as const, description: 'Longitude' },
                type: { type: 'string' as const, description: 'Type: restaurant, tourist_attraction, museum, park, cafe, bar, spa, shopping_mall' },
                keyword: { type: 'string' as const, description: 'Optional keyword filter e.g. sauna, vegan, sushi' },
            },
            required: ['lat', 'lng', 'type'],
        },
    },
    {
        name: 'searchFlights',
        description: 'Search real flights (Aviasales recent prices + Duffel live fares when configured). IATA codes or city names. Returns ranked options (best/cheapest/fastest), a short summary and affiliate booking links.',
        parameters: {
            type: 'object' as const,
            properties: {
                originCode: { type: 'string' as const, description: '3-letter IATA airport code' },
                destinationCode: { type: 'string' as const, description: '3-letter IATA airport code' },
                departureDate: { type: 'string' as const, description: 'YYYY-MM-DD format' },
                returnDate: { type: 'string' as const, description: 'Optional return date, YYYY-MM-DD' },
                adults: { type: 'number' as const, description: 'Number of adults (default 1)' },
            },
            required: ['originCode', 'destinationCode', 'departureDate'],
        },
    },
    {
        name: 'searchHotels',
        description: 'Search real hotels with live rates (LiteAPI) in a city. Returns ranked options (best value/cheapest/top rated/closest), a short summary and affiliate booking links.',
        parameters: {
            type: 'object' as const,
            properties: {
                cityCode: { type: 'string' as const, description: 'City name (e.g. "Barcelona")' },
                checkInDate: { type: 'string' as const, description: 'YYYY-MM-DD format' },
                checkOutDate: { type: 'string' as const, description: 'YYYY-MM-DD format (default: one night)' },
                adults: { type: 'number' as const, description: 'Number of adults (default 2)' },
            },
            required: ['cityCode', 'checkInDate'],
        },
    },
    {
        name: 'getPlacePhotosAndDetails',
        description: 'Get detailed info about a specific place: real photo URL, editorial summary, visitor reviews, opening hours, and what visitors can expect. Use this to ENRICH each activity in the itinerary with a photo and detailed highlights. Call this for EVERY major attraction and restaurant in the itinerary.',
        parameters: {
            type: 'object' as const,
            properties: {
                placeName: { type: 'string' as const, description: 'The exact name of the place (e.g. "Eiffel Tower", "Senso-ji Temple")' },
                city: { type: 'string' as const, description: 'The city name (e.g. "Paris", "Tokyo")' },
            },
            required: ['placeName', 'city'],
        },
    },
    {
        name: 'geocodeLocation',
        description: 'Convert a city or place name into exact coordinates (lat/lng). Essential for showing places on a map.',
        parameters: {
            type: 'object' as const,
            properties: {
                text: { type: 'string' as const, description: 'City name or address' },
            },
            required: ['text'],
        },
    },
    {
        name: 'getWeatherForecast',
        description: 'Get a 5-day weather forecast for a city. Use this to plan outdoor vs indoor activities.',
        parameters: {
            type: 'object' as const,
            properties: {
                city: { type: 'string' as const, description: 'City name' },
            },
            required: ['city'],
        },
    },
    {
        name: 'searchFoursquare',
        description: 'Search Foursquare for specialized recommendations, restaurants, and hidden local spots with ratings.',
        parameters: {
            type: 'object' as const,
            properties: {
                query: { type: 'string' as const, description: 'Search term (e.g. "rooftop bar", "museum")' },
                near: { type: 'string' as const, description: 'City name' },
            },
            required: ['query', 'near'],
        },
    },
    {
        name: 'getCurrencyConversion',
        description: 'Get real-time exchange rates. Default base is USD.',
        parameters: {
            type: 'object' as const,
            properties: {
                base: { type: 'string' as const, description: 'Base currency code (e.g. USD, EUR, GBP)' },
            },
            required: ['base'],
        },
    },
    {
        name: 'searchKiwiFlights',
        description: 'Search flights via Kiwi Tequila API — supports city names (not just IATA), returns prices, airlines, times, and direct booking links.',
        parameters: {
            type: 'object' as const,
            properties: {
                flyFrom: { type: 'string' as const, description: 'Origin city name or IATA code' },
                flyTo: { type: 'string' as const, description: 'Destination city name or IATA code' },
                dateFrom: { type: 'string' as const, description: 'DD/MM/YYYY format' },
                curr: { type: 'string' as const, description: 'Currency code (default USD)' },
            },
            required: ['flyFrom', 'flyTo', 'dateFrom'],
        },
    },
    {
        name: 'searchKiwiHotels',
        description: 'Search hotels via Kiwi Tequila API — returns hotel names, prices, ratings, booking links.',
        parameters: {
            type: 'object' as const,
            properties: {
                cityName: { type: 'string' as const, description: 'City name' },
                checkIn: { type: 'string' as const, description: 'YYYY-MM-DD' },
                checkOut: { type: 'string' as const, description: 'YYYY-MM-DD' },
                curr: { type: 'string' as const, description: 'Currency code (default USD)' },
            },
            required: ['cityName', 'checkIn', 'checkOut'],
        },
    },
    {
        name: 'searchDuffelFlights',
        description: 'Same as searchFlights (kept for older prompts).',
        parameters: {
            type: 'object' as const,
            properties: {
                originCode: { type: 'string' as const, description: 'IATA code for origin' },
                destinationCode: { type: 'string' as const, description: 'IATA code for destination' },
                departureDate: { type: 'string' as const, description: 'YYYY-MM-DD' },
                adults: { type: 'number' as const, description: 'Number of passengers' },
            },
            required: ['originCode', 'destinationCode', 'departureDate'],
        },
    },
    {
        name: 'searchAirbnb',
        description: 'Search Airbnb listings via RapidAPI for unique stays and dynamic pricing.',
        parameters: {
            type: 'object' as const,
            properties: {
                location: { type: 'string' as const, description: 'City or region name' },
                checkIn: { type: 'string' as const, description: 'YYYY-MM-DD' },
                checkOut: { type: 'string' as const, description: 'YYYY-MM-DD' },
                adults: { type: 'number' as const, description: 'Number of guests' },
            },
            required: ['location', 'checkIn', 'checkOut'],
        },
    },
    {
        name: 'searchTravelpayoutsFlights',
        description: 'Same as searchFlights (kept for older prompts).',
        parameters: {
            type: 'object' as const,
            properties: {
                origin: { type: 'string' as const, description: '3-letter IATA code' },
                destination: { type: 'string' as const, description: '3-letter IATA code' },
                departureDate: { type: 'string' as const, description: 'YYYY-MM format' },
                currency: { type: 'string' as const, description: 'Preferred currency (e.g. USD)' },
            },
            required: ['origin', 'destination', 'departureDate'],
        },
    },
    {
        name: 'calculateTravelTime',
        description: 'Calculate realistic travel time between two GPS coordinates using Google Routes API. Use this to ensure itinerary stops are physically reachable and to show travelers how long it takes to walk/drive between activities.',
        parameters: {
            type: 'object' as const,
            properties: {
                originLat: { type: 'number' as const, description: 'Origin latitude' },
                originLng: { type: 'number' as const, description: 'Origin longitude' },
                destinationLat: { type: 'number' as const, description: 'Destination latitude' },
                destinationLng: { type: 'number' as const, description: 'Destination longitude' },
                travelMode: { type: 'string' as const, enum: ['WALK', 'DRIVE', 'TRANSIT', 'BICYCLE'], description: 'Mode of transport (default: WALK)' },
            },
            required: ['originLat', 'originLng', 'destinationLat', 'destinationLng'],
        },
    },
];


// ─── RapidAPI Airbnb Search ───
async function rapidApiSearchAirbnb(params: any) {
    if (!RAPIDAPI_KEY) return null;

    try {
        const options = {
            method: 'GET',
            url: 'https://airbnb13.p.rapidapi.com/search-location',
            params: {
                location: params.location,
                checkin: params.checkIn,
                checkout: params.checkOut,
                adults: params.adults || 1,
                page: '1'
            },
            headers: {
                'X-RapidAPI-Key': RAPIDAPI_KEY,
                'X-RapidAPI-Host': 'airbnb13.p.rapidapi.com'
            }
        };

        const response = await axios.request(options);
        logApiCall({ provider: 'rapidapi', endpoint: 'airbnb' });
        return (response.data.results || []).slice(0, 5).map((item: any) => ({
            city: params.location,
            name: item.name,
            price: item.price.total,
            rating: item.rating,
            roomType: item.type,
            source: 'Airbnb',
            bookingUrl: item.url,
            imageUrl: item.images[0],
            location: item.address,
        }));
    } catch (err: any) {
        console.warn('[Airbnb RapidAPI] Search failed:', err.message);
        return null;
    }
}



// ─── Tool Executor ───
// Takes a tool name and args, calls the right API, and returns results

export async function executeTool(name: string, args: Record<string, any>): Promise<any> {
    try {
        switch (name) {
            case 'searchPlaces': {
                const results = await googleTextSearch(args.query);
                if (!results) return { status: 'error', message: 'No places found for this query.' };
                return { status: 'success', places: results, source: 'Google Maps' };
            }

            case 'getNearbyPlaces': {
                const results = await googleNearbySearch(args.lat, args.lng, args.type, args.keyword);
                if (results.length === 0) return { status: 'success', places: [], message: 'No nearby places found.' };
                return { status: 'success', places: results, source: 'Google Maps Nearby' };
            }

            case 'searchFlights':
            case 'searchDuffelFlights':
            case 'searchTravelpayoutsFlights': {
                const result = await searchFlights({
                    origin: args.originCode || args.origin,
                    destination: args.destinationCode || args.destination,
                    departDate: args.departureDate,
                    returnDate: args.returnDate || null,
                    adults: args.adults || 1,
                    currency: args.currency || 'USD',
                    surface: 'trip-flights',
                });
                if (!result.options.length) return { status: 'unavailable', message: result.meta.warnings.join(' ') || 'No flights found.' };
                return {
                    status: 'success',
                    summary: result.analysis.verdict,
                    flights: result.options.slice(0, 8).map((f) => ({
                        price: f.pricePerPerson,
                        currency: f.currency,
                        airline: f.airlineNames.join(' + '),
                        departure: f.outbound.from,
                        arrival: f.outbound.to,
                        departureTime: f.outbound.departAt,
                        stops: f.stops,
                        durationMin: f.totalDurationMin,
                        tags: f.tags,
                        live: f.isLive,
                        bookingUrl: f.book.goUrl,
                    })),
                    source: result.meta.sources.join(', '),
                };
            }

            case 'searchHotels': {
                const checkIn = args.checkInDate;
                const checkOut = args.checkOutDate || new Date(Date.parse(`${checkIn}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
                const result = await searchHotels({
                    destination: args.cityName || args.cityCode,
                    checkIn,
                    checkOut,
                    adults: args.adults || 2,
                    currency: args.currency || 'USD',
                    surface: 'trip-hotels',
                });
                if (!result.options.length) return { status: 'unavailable', message: result.meta.warnings.join(' ') || 'No hotels found.' };
                return {
                    status: 'success',
                    summary: result.analysis.verdict,
                    hotels: result.options.slice(0, 8).map((h) => ({
                        name: h.name,
                        pricePerNight: h.pricePerNight,
                        currency: h.currency,
                        reviewScore: h.reviewScore,
                        stars: h.stars,
                        distanceKm: h.distanceKm,
                        refundable: h.refundable,
                        tags: h.tags,
                        bookingUrl: h.book.goUrl,
                    })),
                    source: result.meta.sources.join(', '),
                };
            }

            case 'getPlacePhotosAndDetails': {
                const details = await googlePlaceDetails(args.placeName, args.city);
                if (!details) return { status: 'error', message: `Could not find details for "${args.placeName}" in ${args.city}.` };
                return { status: 'success', ...details, source: 'Google Maps' };
            }

            case 'geocodeLocation': {
                const results = await googleGeocode(args.text);
                if (!results) return { status: 'error', message: 'Could not resolve location coordinates.' };
                return { status: 'success', locations: results, source: 'Google Maps' };
            }

            case 'getWeatherForecast': {
                const forecast = await openWeatherForecast(args.city);
                if (!forecast) return { status: 'error', message: 'Weather data unavailable.' };
                return { status: 'success', forecast, source: 'OpenWeatherMap' };
            }

            case 'searchFoursquare': {
                const results = await foursquareSearch(args.query, args.near);
                if (!results) return { status: 'error', message: 'Foursquare search failed.' };
                return { status: 'success', places: results, source: 'Foursquare' };
            }

            case 'getCurrencyConversion': {
                const data = await getCurrencyRates(args.base);
                if (!data) return { status: 'error', message: 'Currency rates unavailable.' };
                return { status: 'success', ...data, source: 'Exchangerate Host' };
            }

            case 'searchKiwiFlights': {
                const results = await kiwiSearchFlights({
                    flyFrom: args.flyFrom,
                    flyTo: args.flyTo,
                    dateFrom: args.dateFrom,
                    curr: args.curr,
                });
                if (!results) return { status: 'unavailable', message: 'Kiwi flight search not available (key missing or API error).' };
                return { status: 'success', flights: results, source: 'Kiwi' };
            }

            case 'searchKiwiHotels': {
                const results = await kiwiSearchHotels({
                    cityName: args.cityName,
                    checkIn: args.checkIn,
                    checkOut: args.checkOut,
                    curr: args.curr,
                });
                if (!results) return { status: 'unavailable', message: 'Kiwi hotel search not available.' };
                return { status: 'success', hotels: results, source: 'Kiwi' };
            }

            case 'searchAirbnb': {
                const results = await rapidApiSearchAirbnb(args);
                if (!results) return { status: 'unavailable', message: 'Airbnb search failed.' };
                return { status: 'success', hotels: results, source: 'Airbnb' };
            }

            case 'calculateTravelTime': {
                const result = await calculateTravelTime({
                    originLat: args.originLat,
                    originLng: args.originLng,
                    destinationLat: args.destinationLat,
                    destinationLng: args.destinationLng,
                    travelMode: args.travelMode || 'WALK',
                });
                if (!result) return { status: 'unavailable', message: 'Routes API unavailable or coordinates invalid.' };
                return { status: 'success', ...result, source: 'Google Routes API' };
            }

            default:
                return { status: 'error', message: `Unknown tool: ${name}` };
        }
    } catch (err: any) {
        console.error(`[Tool:${name}] Error:`, err.message);
        return { status: 'error', message: err.message || 'Tool execution failed.' };
    }
}

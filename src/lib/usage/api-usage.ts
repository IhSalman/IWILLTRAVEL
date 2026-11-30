/**
 * Paid external API usage log (`api_usage_logs`), shown on /admin/usage.
 *
 * - `trackedFetch` is a drop-in `fetch` that recognises paid hosts (Google Maps
 *   Platform, AeroDataBox, ElevenLabs, ...) and logs one row per request.
 * - `logApiCall` logs SDK calls (Amadeus, Duffel) and cache hits from `cached()`.
 *
 * Rows are buffered and written in one insert after the response (Next `after()`),
 * so logging never slows a request down. Never throws.
 */
import { after } from 'next/server';
import { createAdminClient } from '@/utils/supabase/admin';

/**
 * List price in USD per call (or per unit, see `units`). Edit these when your
 * plan or Google's tiers change. Google prices are the first paid tier,
 * before volume discounts and before the monthly free calls.
 */
export const API_PRICING: Record<string, number> = {
    // Google Maps Platform (developers.google.com/maps/billing-and-pricing/pricing)
    'google.places.searchText':              35 / 1000, // Enterprise fields (rating, hours, price level)
    'google.places.searchText.pro':          32 / 1000, // id / name / location only
    'google.places.searchText.atmosphere':   40 / 1000, // + reviews / editorial summary
    'google.places.searchNearby':            35 / 1000,
    'google.places.searchNearby.pro':        32 / 1000,
    'google.places.searchNearby.atmosphere': 40 / 1000,
    'google.places.details':                 20 / 1000,
    'google.places.details.pro':             17 / 1000, // name / status / viewport / maps link only
    'google.places.details.atmosphere':      25 / 1000,
    'google.places.photo':                    7 / 1000,
    'google.places.autocomplete':          2.83 / 1000, // per request; free inside a session that ends in Details
    'google.routes.computeRoutes':            5 / 1000,
    'google.geocode':                         5 / 1000,
    'google.staticMap':                       2 / 1000,
    'google.weather':                      0.15 / 1000,
    'google.airQuality':                      5 / 1000,
    // AeroDataBox via API.Market: Pro plan $5 per 6,000 units, roughly 2 units per call (estimate).
    'aerodatabox.flight':                  2 * 5 / 6000,
    'aerodatabox.airportBoard':            2 * 5 / 6000,
    // ElevenLabs: per character (Creator plan ≈ $22 / 100k characters).
    'elevenlabs.tts':                      22 / 100_000,
    // Duffel: searches are free up to 1,500 per booking, then $0.005 each (with no bookings, every search);
    // each booked order costs about $3 plus 1% (the 1% is not counted here).
    'duffel.offerRequests':               0.005,
    'duffel.orders.create':                   3,
    // Free or affiliate APIs: tracked for volume only. Set a price if you move to a paid plan.
    'amadeus.flightOffers':                   0,
    'amadeus.hotelList':                      0,
    'amadeus.hotelOffers':                    0,
    'amadeus.locations':                      0,
    'kiwi.search':                            0,
    'travelpayouts.search':                   0,
    'travelpayouts.pricesForDates':           0,
    'liteapi.hotels':                         0,
    'liteapi.rates':                          0,
    'foursquare.search':                      0,
    'rapidapi.airbnb':                        0,
};

export interface ApiCall {
    provider: string;
    endpoint: string;
    cacheHit?: boolean;
    /** Billing units, e.g. characters for TTS. Defaults to 1. */
    units?: number;
    /** 'ok', 'error' or an HTTP status. A non-ok call costs nothing. */
    status?: string;
    userId?: string | null;
    feature?: string;
}

export function priceOf(provider: string, endpoint: string): number {
    return API_PRICING[`${provider}.${endpoint}`] ?? 0;
}

type Row = {
    provider: string;
    endpoint: string;
    cache_hit: boolean;
    unit_cost: number;
    cost_estimate: number;
    units: number;
    user_id: string | null;
    feature: string | null;
    status: string;
};

let buffer: Row[] = [];

async function flush(): Promise<void> {
    if (buffer.length === 0) return;
    const rows = buffer;
    buffer = [];
    try {
        const { error } = await createAdminClient().from('api_usage_logs').insert(rows);
        if (error) console.error('[api-usage] insert failed:', error.message);
    } catch (err) {
        console.error('[api-usage] insert failed:', err);
    }
}

export function logApiCall(call: ApiCall): void {
    const unit = priceOf(call.provider, call.endpoint);
    const units = call.units ?? 1;
    const status = call.status ?? 'ok';
    const billable = !call.cacheHit && status === 'ok';
    buffer.push({
        provider: call.provider,
        endpoint: call.endpoint,
        cache_hit: !!call.cacheHit,
        unit_cost: unit,
        cost_estimate: billable ? unit * units : 0,
        units,
        user_id: call.userId && call.userId !== 'guest' ? call.userId : null,
        feature: call.feature ?? null,
        status,
    });
    try {
        after(flush);
    } catch {
        // Outside a request (scripts, tests): write soon, or now if the buffer is large.
        if (buffer.length >= 50) void flush();
        else setTimeout(() => void flush(), 1000);
    }
}

// ─── URL classification ─────────────────────────────────────────────────────

function headerValue(init: RequestInit | undefined, name: string): string {
    const h = init?.headers;
    if (!h) return '';
    if (h instanceof Headers) return h.get(name) ?? '';
    if (Array.isArray(h)) return h.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] ?? '';
    const rec = h as Record<string, string>;
    const key = Object.keys(rec).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? rec[key] : '';
}

const ATMOSPHERE_RE = /reviews|editorialSummary|generativeSummary|serves[A-Z]/;
const ENTERPRISE_RE = /rating|userRatingCount|priceLevel|openingHours|regularOpeningHours|currentOpeningHours|websiteUri|PhoneNumber|ATMOSPHERE/i;

function placesTier(base: string, fieldMask: string): string {
    if (ATMOSPHERE_RE.test(fieldMask)) return `${base}.atmosphere`;
    if (fieldMask && !ENTERPRISE_RE.test(fieldMask)) return `${base}.pro`;
    return base;
}

/** Map a request to a priced endpoint, or null for hosts that are not tracked. */
export function classifyRequest(rawUrl: string, init?: RequestInit): { provider: string; endpoint: string } | null {
    let u: URL;
    try { u = new URL(rawUrl); } catch { return null; }
    const host = u.hostname;
    const path = u.pathname;
    const mask = headerValue(init, 'X-Goog-FieldMask');

    if (host === 'places.googleapis.com') {
        if (path.endsWith(':searchText')) return { provider: 'google', endpoint: placesTier('places.searchText', mask) };
        if (path.endsWith(':searchNearby')) return { provider: 'google', endpoint: placesTier('places.searchNearby', mask) };
        if (path.endsWith(':autocomplete')) return { provider: 'google', endpoint: 'places.autocomplete' };
        if (path.endsWith('/media')) return { provider: 'google', endpoint: 'places.photo' };
        if (path.startsWith('/v1/places/')) {
            if (ATMOSPHERE_RE.test(mask)) return { provider: 'google', endpoint: 'places.details.atmosphere' };
            if (mask && !ENTERPRISE_RE.test(mask)) return { provider: 'google', endpoint: 'places.details.pro' };
            return { provider: 'google', endpoint: 'places.details' };
        }
        return { provider: 'google', endpoint: 'places.other' };
    }
    if (host === 'routes.googleapis.com') return { provider: 'google', endpoint: 'routes.computeRoutes' };
    if (host === 'weather.googleapis.com') return { provider: 'google', endpoint: 'weather' };
    if (host === 'airquality.googleapis.com') return { provider: 'google', endpoint: 'airQuality' };
    if (host === 'maps.googleapis.com') {
        if (path.includes('/geocode/')) return { provider: 'google', endpoint: 'geocode' };
        if (path.includes('/staticmap')) return { provider: 'google', endpoint: 'staticMap' };
        if (path.includes('/place/photo')) return { provider: 'google', endpoint: 'places.photo' };
        return { provider: 'google', endpoint: 'maps.other' };
    }
    if (host.includes('aerodatabox')) {
        return { provider: 'aerodatabox', endpoint: path.includes('/flights/airports/') ? 'airportBoard' : 'flight' };
    }
    if (host === 'api.elevenlabs.io') return { provider: 'elevenlabs', endpoint: 'tts' };
    if (host.endsWith('tequila.kiwi.com')) return { provider: 'kiwi', endpoint: 'search' };
    if (host.endsWith('travelpayouts.com')) {
        return { provider: 'travelpayouts', endpoint: path.includes('prices_for_dates') ? 'pricesForDates' : 'search' };
    }
    if (host === 'api.liteapi.travel') return { provider: 'liteapi', endpoint: path.includes('/rates') ? 'rates' : 'hotels' };
    if (host.endsWith('foursquare.com')) return { provider: 'foursquare', endpoint: 'search' };
    return null;
}

export interface TrackedFetchMeta {
    userId?: string | null;
    feature?: string;
    /** Billing units for this request (e.g. TTS characters). */
    units?: number;
    /** Override the automatic classification. */
    provider?: string;
    endpoint?: string;
}

/** `fetch` that logs paid API requests. Unknown hosts pass through untouched. */
export async function trackedFetch(url: string, init?: RequestInit, meta: TrackedFetchMeta = {}): Promise<Response> {
    const auto = classifyRequest(url, init);
    const target = meta.provider && meta.endpoint ? { provider: meta.provider, endpoint: meta.endpoint } : auto;
    if (!target) return fetch(url, init);
    try {
        const res = await fetch(url, init);
        logApiCall({
            ...target,
            units: meta.units,
            userId: meta.userId,
            feature: meta.feature,
            status: res.ok || res.status === 204 ? 'ok' : String(res.status),
        });
        return res;
    } catch (err) {
        logApiCall({ ...target, units: meta.units, userId: meta.userId, feature: meta.feature, status: 'error' });
        throw err;
    }
}

/** Log an SDK call (Amadeus, Duffel) around a promise. */
export async function trackCall<T>(provider: string, endpoint: string, fn: () => Promise<T>, meta: Omit<TrackedFetchMeta, 'provider' | 'endpoint'> = {}): Promise<T> {
    try {
        const out = await fn();
        logApiCall({ provider, endpoint, units: meta.units, userId: meta.userId, feature: meta.feature, status: 'ok' });
        return out;
    } catch (err) {
        logApiCall({ provider, endpoint, units: meta.units, userId: meta.userId, feature: meta.feature, status: 'error' });
        throw err;
    }
}

/**
 * LiteAPI (Nuitée) hotel data and live rates. Free API key at liteapi.travel.
 *   GET  /data/hotels   hotel list for a city (name, stars, rating, reviews, photo, location)
 *   POST /hotels/rates  live room rates for up to ~60 hotels at once
 * Shown price: the hotel's public "suggested selling price" when LiteAPI gives one
 * (closest to what Booking.com/Agoda show), else LiteAPI's retail total.
 */
import { trackedFetch } from '@/lib/usage/api-usage';
import { agodaSearchUrl, bookingSearchUrl, tripcomHotelUrl } from '../affiliate';
import { haversineKm } from '../format';
import type { HotelOption } from '../types';

const BASE = 'https://api.liteapi.travel/v3.0';

export const liteapiConfigured = () => !!process.env.LITEAPI_KEY;

export interface LiteHotel {
    id: string;
    name: string;
    address?: string | null;
    city?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    stars?: number | null;
    rating?: number | null;
    reviewCount?: number | null;
    main_photo?: string | null;
    thumbnail?: string | null;
}

export interface RateSummary {
    /** Total for the stay, all nights. */
    total: number;
    currency: string;
    refundable: boolean;
    breakfast: boolean;
    roomName: string | null;
}

export type RawHotel = Omit<HotelOption, 'book' | 'compare' | 'tags' | 'score'> & {
    bookUrl: string;
    compareUrls: string[];
};

function headers(): Record<string, string> {
    return { 'X-API-Key': process.env.LITEAPI_KEY || '', Accept: 'application/json', 'Content-Type': 'application/json' };
}

/** Hotels in a city (or around a point). Only the fields we show are kept, so the cache stays small. */
export async function fetchHotelList(p: {
    countryCode: string;
    cityName?: string | null;
    center?: { lat: number; lng: number } | null;
    limit?: number;
}): Promise<LiteHotel[] | null> {
    if (!liteapiConfigured()) return null;
    const q = new URLSearchParams({ countryCode: p.countryCode.toUpperCase(), limit: String(p.limit ?? 200) });
    if (p.center) {
        q.set('latitude', String(p.center.lat));
        q.set('longitude', String(p.center.lng));
        q.set('radius', '12000');
    } else if (p.cityName) {
        q.set('cityName', p.cityName);
    }
    try {
        const res = await trackedFetch(`${BASE}/data/hotels?${q}`, { headers: headers(), signal: AbortSignal.timeout(10000) }, {
            provider: 'liteapi',
            endpoint: 'hotels',
            feature: 'travel-search',
        });
        if (!res.ok) {
            console.warn('[LiteAPI] /data/hotels responded', res.status);
            return [];
        }
        const data = await res.json();
        return (Array.isArray(data?.data) ? data.data : [])
            .filter((h: any) => h?.id && h?.name)
            .map((h: any): LiteHotel => ({
                id: String(h.id),
                name: String(h.name),
                address: h.address || null,
                city: h.city || null,
                latitude: Number.isFinite(Number(h.latitude)) ? Number(h.latitude) : null,
                longitude: Number.isFinite(Number(h.longitude)) ? Number(h.longitude) : null,
                stars: Number(h.stars) > 0 ? Number(h.stars) : null,
                rating: Number(h.rating) > 0 ? Number(h.rating) : null,
                reviewCount: Number(h.reviewCount) > 0 ? Number(h.reviewCount) : null,
                main_photo: h.main_photo || null,
                thumbnail: h.thumbnail || null,
            }));
    } catch (err: any) {
        console.warn('[LiteAPI] /data/hotels error:', err?.message || err);
        return [];
    }
}

const BREAKFAST_BOARDS = new Set(['BB', 'HB', 'FB', 'AI']);

const amountOf = (v: any): number | null => {
    const x = Array.isArray(v) ? v[0] : v;
    const n = Number(x?.amount);
    return Number.isFinite(n) && n > 0 ? n : null;
};
const currencyOf = (v: any): string | null => (Array.isArray(v) ? v[0] : v)?.currency || null;

/** Cheapest offer for one hotel, plus whether any rate is refundable / includes breakfast. */
export function summarizeRates(entry: any, fallbackCurrency: string): RateSummary | null {
    let best: RateSummary | null = null;
    let refundable = false;
    let breakfast = false;
    for (const rt of entry?.roomTypes || []) {
        const rates: any[] = rt?.rates || [];
        for (const r of rates) {
            if (r?.cancellationPolicies?.refundableTag === 'RFN') refundable = true;
            const board = String(r?.boardType || '').toUpperCase();
            if (BREAKFAST_BOARDS.has(board) || /breakfast/i.test(String(r?.boardName || ''))) breakfast = true;
        }
        const first = rates[0];
        const total =
            amountOf(rt?.suggestedSellingPrice) ??
            amountOf(first?.retailRate?.suggestedSellingPrice) ??
            amountOf(rt?.offerRetailRate) ??
            amountOf(first?.retailRate?.total);
        if (total == null) continue;
        const currency =
            currencyOf(rt?.suggestedSellingPrice) ||
            currencyOf(first?.retailRate?.suggestedSellingPrice) ||
            currencyOf(rt?.offerRetailRate) ||
            currencyOf(first?.retailRate?.total) ||
            fallbackCurrency;
        if (!best || total < best.total) {
            best = { total, currency, refundable: false, breakfast: false, roomName: first?.name || null };
        }
    }
    return best ? { ...best, refundable, breakfast } : null;
}

export async function fetchRates(p: {
    hotelIds: string[];
    checkIn: string;
    checkOut: string;
    adults: number;
    currency: string;
}): Promise<Map<string, RateSummary> | null> {
    if (!liteapiConfigured() || !p.hotelIds.length) return null;
    try {
        const res = await trackedFetch(
            `${BASE}/hotels/rates`,
            {
                method: 'POST',
                headers: headers(),
                body: JSON.stringify({
                    hotelIds: p.hotelIds,
                    occupancies: [{ adults: p.adults }],
                    currency: p.currency.toUpperCase(),
                    guestNationality: 'US',
                    checkin: p.checkIn,
                    checkout: p.checkOut,
                    timeout: 8,
                }),
                signal: AbortSignal.timeout(15000),
            },
            { provider: 'liteapi', endpoint: 'rates', feature: 'travel-search' },
        );
        if (!res.ok) {
            console.warn('[LiteAPI] /hotels/rates responded', res.status);
            return new Map();
        }
        const data = await res.json();
        const out = new Map<string, RateSummary>();
        for (const entry of Array.isArray(data?.data) ? data.data : []) {
            const s = summarizeRates(entry, p.currency);
            if (entry?.hotelId && s) out.set(String(entry.hotelId), s);
        }
        return out;
    } catch (err: any) {
        console.warn('[LiteAPI] /hotels/rates error:', err?.message || err);
        return new Map();
    }
}

/** Merge static hotel data with its rate into the shared shape (book links still plain URLs). */
export function liteHotelToRaw(
    h: LiteHotel,
    rate: RateSummary,
    ctx: { nights: number; adults: number; checkIn: string; checkOut: string; city: string; center: { lat: number; lng: number } | null },
): RawHotel {
    const stay = { query: `${h.name}, ${h.city || ctx.city}`, checkIn: ctx.checkIn, checkOut: ctx.checkOut, adults: ctx.adults };
    const hasPoint = h.latitude != null && h.longitude != null;
    return {
        id: `lite:${h.id}`,
        name: h.name,
        stars: h.stars ?? null,
        reviewScore: h.rating ?? null,
        reviewCount: h.reviewCount ?? null,
        address: h.address ?? null,
        lat: h.latitude ?? null,
        lng: h.longitude ?? null,
        distanceKm:
            hasPoint && ctx.center
                ? Math.round(haversineKm(ctx.center, { lat: h.latitude!, lng: h.longitude! }) * 10) / 10
                : null,
        photo: h.main_photo || h.thumbnail || null,
        pricePerNight: Math.round(rate.total / Math.max(1, ctx.nights)),
        totalPrice: Math.round(rate.total),
        currency: rate.currency.toUpperCase(),
        nights: ctx.nights,
        roomName: rate.roomName,
        refundable: rate.refundable,
        breakfast: rate.breakfast,
        source: 'liteapi',
        bookUrl: bookingSearchUrl(stay),
        compareUrls: [agodaSearchUrl(stay), tripcomHotelUrl(stay)],
    };
}

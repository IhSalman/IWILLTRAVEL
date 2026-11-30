/**
 * Hotel search: LiteAPI hotel list (cached 7 days) + live rates (cached 30 min),
 * ranked and explained. Book buttons go to Booking.com / Agoda / Trip.com via /api/go.
 * Server only.
 */
import { cached, DAY_MS } from '@/utils/cache';
import { airportsForCity } from '@/lib/airports';
import { resolveDestinationById } from '@/lib/geo/destination-api';
import { agodaSearchUrl, bookingSearchUrl, tripcomHotelUrl } from '../affiliate';
import { analyzeHotels, rankHotels } from '../analyze';
import { median, nightsBetween } from '../format';
import { partnerLink } from '../go-link';
import type { HotelOption, HotelSearchParams, HotelSearchResult, PartnerLink } from '../types';
import { fetchHotelList, fetchRates, liteapiConfigured, liteHotelToRaw, type LiteHotel, type RateSummary } from './liteapi';

const RATES_TTL_MS = 30 * 60 * 1000;
const MAX_PRICED = 60;
const MAX_RESULTS = 40;

interface Place {
    name: string;
    countryCode: string | null;
    center: { lat: number; lng: number } | null;
}

async function resolvePlace(p: HotelSearchParams): Promise<Place> {
    const name = p.destination.split(',')[0].trim();
    if (p.center && p.countryCode) return { name, countryCode: p.countryCode.toUpperCase(), center: p.center };
    if (p.placeId) {
        const d = await resolveDestinationById(p.placeId).catch(() => null);
        if (d) return { name: d.name, countryCode: d.countryCode, center: d.center };
    }
    // Free fallback: the bundled airport list knows the country of most travel cities.
    const ap = airportsForCity(name)[0];
    return { name, countryCode: p.countryCode?.toUpperCase() || ap?.country || null, center: p.center || null };
}

/** Pick which hotels to price: most-reviewed first, so the list is not filled with empty listings. */
function shortlist(list: LiteHotel[]): LiteHotel[] {
    return [...list].sort((a, b) => (b.reviewCount ?? 0) - (a.reviewCount ?? 0)).slice(0, MAX_PRICED);
}

function centreOf(list: LiteHotel[]): { lat: number; lng: number } | null {
    const lats = list.map((h) => h.latitude).filter((v): v is number => v != null);
    const lngs = list.map((h) => h.longitude).filter((v): v is number => v != null);
    const lat = median(lats.map((v) => v * 1e5));
    const lng = median(lngs.map((v) => v * 1e5));
    return lat != null && lng != null ? { lat: lat / 1e5, lng: lng / 1e5 } : null;
}

export async function searchHotels(params: HotelSearchParams): Promise<HotelSearchResult> {
    const currency = (params.currency || 'USD').toUpperCase();
    const adults = Math.min(9, Math.max(1, Math.round(params.adults || 2)));
    const nights = nightsBetween(params.checkIn, params.checkOut);
    const warnings: string[] = [];
    const place = await resolvePlace(params);

    const stay = { query: place.name, checkIn: params.checkIn, checkOut: params.checkOut, adults };
    const compare = [bookingSearchUrl(stay), agodaSearchUrl(stay), tripcomHotelUrl(stay)]
        .map((u) => partnerLink(u, params.surface))
        .filter((l): l is PartnerLink => !!l);

    let options: HotelOption[] = [];
    let sources: string[] = [];

    if (!liteapiConfigured()) {
        warnings.push('Live hotel prices are not set up yet. Use the comparison links below.');
    } else if (!place.countryCode) {
        warnings.push(`We couldn't place "${params.destination}". Try picking it from the suggestions.`);
    } else {
        const listKey = place.center
            ? `hl:v1:${place.countryCode}:${place.center.lat.toFixed(2)},${place.center.lng.toFixed(2)}`
            : `hl:v1:${place.countryCode}:${place.name.toLowerCase()}`;
        const list =
            (await cached(listKey, 7 * DAY_MS, () => fetchHotelList({ countryCode: place.countryCode!, cityName: place.name, center: place.center }), {
                provider: 'liteapi',
                endpoint: 'hotels',
            })) || [];
        const picked = shortlist(list);
        const center = place.center || centreOf(picked);

        const ratesKey = `hr:v1:${listKey}:${params.checkIn}:${params.checkOut}:${adults}:${currency}`;
        const rates = picked.length
            ? await cached(
                  ratesKey,
                  RATES_TTL_MS,
                  async () => {
                      const m = await fetchRates({ hotelIds: picked.map((h) => h.id), checkIn: params.checkIn, checkOut: params.checkOut, adults, currency });
                      return m && m.size ? Object.fromEntries(m) : null;
                  },
                  { provider: 'liteapi', endpoint: 'rates' },
              )
            : null;

        const byId = rates as Record<string, RateSummary> | null;
        const raw = picked
            .filter((h) => byId?.[h.id])
            .map((h) => liteHotelToRaw(h, byId![h.id], { nights, adults, checkIn: params.checkIn, checkOut: params.checkOut, city: place.name, center }))
            .filter((h) => h.currency === currency);

        options = rankHotels(
            raw.map(({ bookUrl, compareUrls, ...h }) => ({
                ...h,
                book: partnerLink(bookUrl, params.surface) || compare[0],
                compare: compareUrls.map((u) => partnerLink(u, params.surface)).filter((l): l is PartnerLink => !!l),
            })),
        ).slice(0, MAX_RESULTS);

        if (options.length) sources = ['LiteAPI (live rates)'];
        else warnings.push('No available hotels found for these dates. Try other dates or the comparison links below.');
    }

    return {
        query: { destination: place.name, checkIn: params.checkIn, checkOut: params.checkOut, nights, adults, currency },
        options,
        analysis: analyzeHotels(options, { currency }),
        compare,
        meta: { sources, warnings, generatedAt: new Date().toISOString() },
    };
}

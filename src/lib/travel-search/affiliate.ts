/**
 * Partner deep links (pure URL builders, safe on the client).
 *
 * These build the plain brand URL for a search. The affiliate marker is added
 * server-side in /api/go (see go-link.ts), so it never has to live in page code.
 */
import type { Brand } from './types';

export const BRAND_LABEL: Record<Brand, string> = {
    aviasales: 'Aviasales',
    booking: 'Booking.com',
    agoda: 'Agoda',
    tripcom: 'Trip.com',
};

/** Hosts /api/go may redirect to. Anything else is refused (no open redirect). */
const BRAND_HOSTS: Record<Brand, string[]> = {
    aviasales: ['aviasales.com'],
    booking: ['booking.com'],
    agoda: ['agoda.com'],
    tripcom: ['trip.com'],
};

export function brandForUrl(raw: string): Brand | null {
    let host: string;
    try {
        const u = new URL(raw);
        if (u.protocol !== 'https:') return null;
        host = u.hostname.toLowerCase();
    } catch {
        return null;
    }
    for (const [brand, hosts] of Object.entries(BRAND_HOSTS) as [Brand, string[]][]) {
        if (hosts.some((h) => host === h || host.endsWith(`.${h}`))) return brand;
    }
    return null;
}

const ddmm = (ymd: string) => `${ymd.slice(8, 10)}${ymd.slice(5, 7)}`;
const clampPax = (n: number) => Math.min(9, Math.max(1, Math.round(n || 1)));

/** Aviasales results page for a route, e.g. /search/HEL1512BCN22121. */
export function aviasalesSearchUrl(p: { origin: string; destination: string; departDate: string; returnDate?: string | null; adults: number }): string {
    const o = p.origin.toUpperCase();
    const d = p.destination.toUpperCase();
    const ret = p.returnDate ? ddmm(p.returnDate) : '';
    return `https://www.aviasales.com/search/${o}${ddmm(p.departDate)}${d}${ret}${clampPax(p.adults)}`;
}

/** Turn the `link` path from the Travelpayouts Data API into a full Aviasales URL. */
export function aviasalesFromDataLink(link: string | null | undefined): string | null {
    if (!link || !link.startsWith('/')) return null;
    return `https://www.aviasales.com${link}`;
}

export function tripcomFlightUrl(p: { origin: string; destination: string; departDate: string; returnDate?: string | null; adults: number }): string {
    const q = new URLSearchParams({
        dcity: p.origin.toLowerCase(),
        acity: p.destination.toLowerCase(),
        ddate: p.departDate,
        triptype: p.returnDate ? 'rt' : 'ow',
        class: 'y',
        quantity: String(clampPax(p.adults)),
    });
    if (p.returnDate) q.set('rdate', p.returnDate);
    return `https://www.trip.com/flights/showfarefirst?${q}`;
}

interface StayQuery {
    /** Hotel name and city, or just the city. */
    query: string;
    checkIn: string;
    checkOut: string;
    adults: number;
}

export function bookingSearchUrl(p: StayQuery): string {
    const q = new URLSearchParams({
        ss: p.query,
        checkin: p.checkIn,
        checkout: p.checkOut,
        group_adults: String(clampPax(p.adults)),
        no_rooms: '1',
        group_children: '0',
    });
    return `https://www.booking.com/searchresults.html?${q}`;
}

export function agodaSearchUrl(p: StayQuery): string {
    const nights = Math.max(1, Math.round((Date.parse(p.checkOut) - Date.parse(p.checkIn)) / 86_400_000) || 1);
    const q = new URLSearchParams({
        textToSearch: p.query,
        checkIn: p.checkIn,
        checkOut: p.checkOut,
        los: String(nights),
        adults: String(clampPax(p.adults)),
        rooms: '1',
    });
    return `https://www.agoda.com/search?${q}`;
}

export function tripcomHotelUrl(p: StayQuery): string {
    const q = new URLSearchParams({
        keyword: p.query,
        checkin: p.checkIn,
        checkout: p.checkOut,
        adult: String(clampPax(p.adults)),
        crn: '1',
    });
    return `https://www.trip.com/hotels/list?${q}`;
}

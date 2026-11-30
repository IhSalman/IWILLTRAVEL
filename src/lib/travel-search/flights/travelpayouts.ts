/**
 * Travelpayouts / Aviasales Data API (free with a Travelpayouts account).
 * GET /aviasales/v3/prices_for_dates: cheapest tickets Aviasales users found in
 * roughly the last 48 hours. Prices are per adult. Not a live fare: the page
 * labels them "recently found" and the final price is on Aviasales.
 */
import { trackedFetch } from '@/lib/usage/api-usage';
import { airlineName } from '@/lib/airlines';
import { aviasalesFromDataLink, aviasalesSearchUrl } from '../affiliate';
import type { CalendarDay, FlightOption } from '../types';

const BASE = 'https://api.travelpayouts.com/aviasales/v3/prices_for_dates';

export interface TpTicket {
    origin?: string;
    destination?: string;
    origin_airport?: string;
    destination_airport?: string;
    price?: number;
    airline?: string;
    flight_number?: string | number;
    departure_at?: string;
    return_at?: string;
    transfers?: number;
    return_transfers?: number;
    duration?: number;
    duration_to?: number;
    duration_back?: number;
    link?: string;
}

/** A provider result before ranking: the book link is still a plain brand URL. */
export type RawFlight = Omit<FlightOption, 'book' | 'tags' | 'score'> & { bookUrl: string };

export const travelpayoutsConfigured = () => !!process.env.TRAVELPAYOUTS_TOKEN;

export async function fetchPricesForDates(p: {
    origin: string;
    destination: string;
    /** YYYY-MM-DD for one day, YYYY-MM for a whole month. */
    departureAt: string;
    returnAt?: string | null;
    direct?: boolean;
    currency: string;
    limit: number;
}): Promise<TpTicket[] | null> {
    const token = process.env.TRAVELPAYOUTS_TOKEN;
    if (!token) return null;
    const q = new URLSearchParams({
        origin: p.origin,
        destination: p.destination,
        departure_at: p.departureAt,
        one_way: p.returnAt ? 'false' : 'true',
        direct: p.direct ? 'true' : 'false',
        sorting: 'price',
        unique: 'false',
        currency: p.currency.toLowerCase(),
        limit: String(p.limit),
        page: '1',
    });
    if (p.returnAt) q.set('return_at', p.returnAt);
    try {
        const res = await trackedFetch(
            `${BASE}?${q}`,
            { headers: { 'X-Access-Token': token, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) },
            { provider: 'travelpayouts', endpoint: 'pricesForDates', feature: 'travel-search' },
        );
        if (!res.ok) {
            console.warn('[Travelpayouts] prices_for_dates responded', res.status);
            return [];
        }
        const data = await res.json();
        return data?.success && Array.isArray(data.data) ? (data.data as TpTicket[]) : [];
    } catch (err: any) {
        console.warn('[Travelpayouts] prices_for_dates error:', err?.message || err);
        return [];
    }
}

/** Normalise one Data API ticket. Returns null for tickets missing a price or date. */
export function tpTicketToFlight(t: TpTicket, ctx: { adults: number; currency: string; returnDate?: string | null }): RawFlight | null {
    const perPerson = Number(t.price);
    if (!Number.isFinite(perPerson) || perPerson <= 0 || !t.departure_at) return null;
    const from = (t.origin_airport || t.origin || '').toUpperCase();
    const to = (t.destination_airport || t.destination || '').toUpperCase();
    const carrier = (t.airline || '').toUpperCase();
    const number = t.flight_number != null && String(t.flight_number) !== '' ? `${carrier}${t.flight_number}` : null;
    const outDur = Number(t.duration_to ?? (t.return_at ? NaN : t.duration));
    const backDur = Number(t.duration_back);
    const hasReturn = !!t.return_at;
    const outbound = {
        from,
        to,
        departAt: t.departure_at,
        arriveAt: null,
        durationMin: Number.isFinite(outDur) && outDur > 0 ? outDur : null,
        stops: Math.max(0, Number(t.transfers) || 0),
        via: [],
    };
    const inbound = hasReturn
        ? {
              from: to,
              to: from,
              departAt: t.return_at!,
              arriveAt: null,
              durationMin: Number.isFinite(backDur) && backDur > 0 ? backDur : null,
              stops: Math.max(0, Number(t.return_transfers) || 0),
              via: [],
          }
        : null;
    const total =
        outbound.durationMin != null && (!inbound || inbound.durationMin != null)
            ? outbound.durationMin + (inbound?.durationMin ?? 0)
            : null;
    const bookUrl =
        aviasalesFromDataLink(t.link) ||
        aviasalesSearchUrl({
            origin: t.origin || from,
            destination: t.destination || to,
            departDate: t.departure_at.slice(0, 10),
            returnDate: t.return_at ? t.return_at.slice(0, 10) : null,
            adults: ctx.adults,
        });
    return {
        id: `tp:${number || carrier}:${t.departure_at}:${t.return_at || ''}`,
        price: Math.round(perPerson * ctx.adults),
        pricePerPerson: Math.round(perPerson),
        currency: ctx.currency.toUpperCase(),
        airlines: carrier ? [carrier] : [],
        airlineNames: carrier ? [airlineName(carrier) || carrier] : [],
        flightNumbers: number ? [number] : [],
        outbound,
        inbound,
        totalDurationMin: total,
        stops: Math.max(outbound.stops, inbound?.stops ?? 0),
        source: 'travelpayouts',
        isLive: false,
        bookUrl,
    };
}

const DAY = 86_400_000;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / DAY);

/**
 * Cheapest price (per person) for each departure day in `tickets`.
 * Round trips only count tickets with the same trip length as the one searched.
 */
export function cheapestByDay(tickets: TpTicket[], departDate: string, returnDate?: string | null): CalendarDay[] {
    const want = returnDate ? daysBetween(departDate, returnDate) : null;
    const best = new Map<string, number>();
    for (const t of tickets) {
        if (!t.departure_at || !(Number(t.price) > 0)) continue;
        if (want != null && (!t.return_at || daysBetween(t.departure_at, t.return_at) !== want)) continue;
        if (want == null && t.return_at) continue;
        const day = t.departure_at.slice(0, 10);
        const price = Math.round(Number(t.price));
        if (!best.has(day) || price < best.get(day)!) best.set(day, price);
    }
    return Array.from(best, ([date, price]) => ({ date, price })).sort((a, b) => a.date.localeCompare(b.date));
}

/** The ±3-day window around `departDate`. */
export function nearbyDays(days: CalendarDay[], departDate: string): CalendarDay[] {
    const centre = Date.parse(departDate);
    const window = new Set(Array.from({ length: 7 }, (_, i) => ymd(centre + (i - 3) * DAY)));
    return days.filter((d) => window.has(d.date));
}

/** Months (YYYY-MM) touched by the ±3-day window around a date. */
export function windowMonths(date: string): string[] {
    const c = Date.parse(date);
    return Array.from(new Set([ymd(c - 3 * DAY).slice(0, 7), ymd(c + 3 * DAY).slice(0, 7)]));
}

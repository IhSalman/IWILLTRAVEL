/**
 * Duffel live fares (optional: only when DUFFEL_TOKEN is set).
 * Searches are free up to a 1,500:1 search-to-book ratio; with no bookings each
 * search costs about $0.005 (excess-search fee). We never book through Duffel
 * here: the Book button goes to the Aviasales affiliate link for the same route.
 */
import { trackCall } from '@/lib/usage/api-usage';
import { airlineName } from '@/lib/airlines';
import { aviasalesSearchUrl } from '../affiliate';
import { convert } from '../fx';
import type { FlightLeg } from '../types';
import type { RawFlight } from './travelpayouts';

export const duffelConfigured = () => !!process.env.DUFFEL_TOKEN;

/** ISO 8601 duration (PT6H10M, P1DT2H) → minutes. */
export function isoDurationToMin(d: string | null | undefined): number | null {
    if (!d) return null;
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(d);
    if (!m) return null;
    const mins = (Number(m[1] || 0) * 24 + Number(m[2] || 0)) * 60 + Number(m[3] || 0);
    return mins > 0 ? mins : null;
}

function legFrom(slice: any): FlightLeg {
    const segs: any[] = slice?.segments || [];
    const first = segs[0];
    const last = segs[segs.length - 1];
    return {
        from: slice?.origin?.iata_code || first?.origin?.iata_code || '',
        to: slice?.destination?.iata_code || last?.destination?.iata_code || '',
        departAt: first?.departing_at || null,
        arriveAt: last?.arriving_at || null,
        durationMin: isoDurationToMin(slice?.duration),
        stops: Math.max(0, segs.length - 1),
        via: segs.slice(0, -1).map((s) => s?.destination?.iata_code).filter(Boolean),
    };
}

/** Normalise one Duffel offer (price already converted to the wanted currency). */
export function duffelOfferToFlight(offer: any, ctx: { adults: number; currency: string; total: number; returnDate?: string | null }): RawFlight | null {
    const slices: any[] = offer?.slices || [];
    if (!slices.length || !(ctx.total > 0)) return null;
    const outbound = legFrom(slices[0]);
    const inbound = slices[1] ? legFrom(slices[1]) : null;
    const segs: any[] = slices.flatMap((s) => s?.segments || []);
    const carriers: string[] = Array.from(new Set(segs.map((s) => s?.marketing_carrier?.iata_code).filter(Boolean)));
    const numbers = segs
        .map((s) => (s?.marketing_carrier?.iata_code && s?.marketing_carrier_flight_number ? `${s.marketing_carrier.iata_code}${s.marketing_carrier_flight_number}` : null))
        .filter(Boolean) as string[];
    const total =
        outbound.durationMin != null && (!inbound || inbound.durationMin != null)
            ? outbound.durationMin + (inbound?.durationMin ?? 0)
            : null;
    return {
        id: `duffel:${offer.id}`,
        price: Math.round(ctx.total),
        pricePerPerson: Math.round(ctx.total / Math.max(1, ctx.adults)),
        currency: ctx.currency.toUpperCase(),
        airlines: carriers,
        airlineNames: carriers.map((c) => airlineName(c) || segs.find((s) => s?.marketing_carrier?.iata_code === c)?.marketing_carrier?.name || c),
        flightNumbers: numbers,
        outbound,
        inbound,
        totalDurationMin: total,
        stops: Math.max(outbound.stops, inbound?.stops ?? 0),
        source: 'duffel',
        isLive: true,
        bookUrl: aviasalesSearchUrl({
            origin: outbound.from,
            destination: outbound.to,
            departDate: (outbound.departAt || '').slice(0, 10),
            returnDate: ctx.returnDate || null,
            adults: ctx.adults,
        }),
    };
}

export async function duffelSearch(p: {
    origin: string;
    destination: string;
    departDate: string;
    returnDate?: string | null;
    adults: number;
    currency: string;
}): Promise<RawFlight[]> {
    const token = process.env.DUFFEL_TOKEN;
    if (!token) return [];
    try {
        const { Duffel } = await import('@duffel/api');
        const duffel = new Duffel({ token });
        const slices: any[] = [{ origin: p.origin, destination: p.destination, departure_date: p.departDate }];
        if (p.returnDate) slices.push({ origin: p.destination, destination: p.origin, departure_date: p.returnDate });
        const res: any = await trackCall('duffel', 'offerRequests', () =>
            duffel.offerRequests.create({
                slices,
                passengers: Array.from({ length: p.adults }, () => ({ type: 'adult' })),
                cabin_class: 'economy',
                return_offers: true,
                supplier_timeout: 12000,
            } as any),
            { feature: 'travel-search' },
        );
        const offers: any[] = (res?.data?.offers || []).slice(0, 40);
        const out: RawFlight[] = [];
        for (const offer of offers) {
            const total = await convert(Number(offer.total_amount), offer.total_currency || p.currency, p.currency);
            if (total == null) continue;
            const f = duffelOfferToFlight(offer, { adults: p.adults, currency: p.currency, total, returnDate: p.returnDate });
            if (f) out.push(f);
        }
        return out;
    } catch (err: any) {
        console.warn('[Duffel] search failed:', err?.message || err);
        return [];
    }
}

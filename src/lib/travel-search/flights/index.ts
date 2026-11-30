/**
 * Flight search: Travelpayouts (recent prices, free) + Duffel (live, optional),
 * merged, de-duplicated, ranked and explained. Server only.
 */
import { cached } from '@/utils/cache';
import { cityToIata, getAirport } from '@/lib/airports';
import { aviasalesSearchUrl, tripcomFlightUrl } from '../affiliate';
import { analyzeFlights, rankFlights } from '../analyze';
import { partnerLink } from '../go-link';
import type { CalendarDay, FlightOption, FlightSearchParams, FlightSearchResult, PartnerLink } from '../types';
import { duffelConfigured, duffelSearch } from './duffel';
import {
    cheapestByDay,
    fetchPricesForDates,
    nearbyDays,
    tpTicketToFlight,
    travelpayoutsConfigured,
    windowMonths,
    type RawFlight,
    type TpTicket,
} from './travelpayouts';

const SEARCH_TTL_MS = 20 * 60 * 1000;
const CALENDAR_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_RESULTS = 30;

export function resolveAirport(input: string): { code: string; name: string } | null {
    const code = cityToIata(input);
    if (!code) return null;
    const ap = getAirport(code);
    const city = ap?.city.replace(/\s*\(.*\)\s*/, '').trim();
    return { code, name: city ? `${city} (${code})` : code };
}

/** Same flight from two providers → keep the live one, else the cheaper one. */
export function dedupeFlights(list: RawFlight[]): RawFlight[] {
    const byKey = new Map<string, RawFlight>();
    for (const f of list) {
        const key = f.flightNumbers.length
            ? `${f.flightNumbers.join('-')}|${(f.outbound.departAt || '').slice(0, 16)}|${(f.inbound?.departAt || '').slice(0, 16)}`
            : f.id;
        const prev = byKey.get(key);
        if (!prev || (f.isLive && !prev.isLive) || (f.isLive === prev.isLive && f.price < prev.price)) byKey.set(key, f);
    }
    return Array.from(byKey.values());
}

interface RawSearch {
    flights: RawFlight[];
    sources: string[];
}

async function searchProviders(q: { origin: string; destination: string; departDate: string; returnDate: string | null; adults: number; currency: string }): Promise<RawSearch | null> {
    const tpArgs = { origin: q.origin, destination: q.destination, departureAt: q.departDate, returnAt: q.returnDate, currency: q.currency };
    const [all, direct, live] = await Promise.all([
        fetchPricesForDates({ ...tpArgs, limit: MAX_RESULTS }),
        fetchPricesForDates({ ...tpArgs, direct: true, limit: 10 }),
        duffelSearch(q),
    ]);
    const tickets = [...(all || []), ...(direct || [])];
    const recent = tickets
        .map((t) => tpTicketToFlight(t, { adults: q.adults, currency: q.currency, returnDate: q.returnDate }))
        .filter((f): f is RawFlight => !!f);
    const flights = dedupeFlights([...live, ...recent]);
    if (!flights.length) return null; // not cached, so a temporary failure is retried
    const sources = [...(recent.length ? ['Aviasales (recent prices)'] : []), ...(live.length ? ['Duffel (live fares)'] : [])];
    return { flights, sources };
}

async function monthTickets(q: { origin: string; destination: string; departDate: string; returnDate: string | null; currency: string }): Promise<TpTicket[]> {
    const depMonths = windowMonths(q.departDate);
    const retMonths = q.returnDate ? windowMonths(q.returnDate) : [null];
    const pairs = depMonths.flatMap((d) => retMonths.map((r) => [d, r] as const));
    const lists = await Promise.all(
        pairs.map(([d, r]) =>
            cached(
                `fcal:v1:${q.origin}:${q.destination}:${d}:${r || '-'}:${q.currency}`,
                CALENDAR_TTL_MS,
                async () => (await fetchPricesForDates({ origin: q.origin, destination: q.destination, departureAt: d, returnAt: r, currency: q.currency, limit: 1000 })) || [],
            ),
        ),
    );
    return lists.flat();
}

function compareLinks(p: { origin: string; destination: string; departDate: string; returnDate: string | null; adults: number }, surface: FlightSearchParams['surface']): PartnerLink[] {
    return [aviasalesSearchUrl(p), tripcomFlightUrl(p)]
        .map((u) => partnerLink(u, surface))
        .filter((l): l is PartnerLink => !!l);
}

export async function searchFlights(params: FlightSearchParams): Promise<FlightSearchResult> {
    const currency = (params.currency || 'USD').toUpperCase();
    const adults = Math.min(9, Math.max(1, Math.round(params.adults || 1)));
    const returnDate = params.returnDate || null;
    const warnings: string[] = [];

    const o = resolveAirport(params.origin);
    const d = resolveAirport(params.destination);
    if (!o) warnings.push(`We couldn't find an airport for "${params.origin}".`);
    if (!d) warnings.push(`We couldn't find an airport for "${params.destination}".`);

    const query = {
        origin: o?.code || params.origin.toUpperCase(),
        destination: d?.code || params.destination.toUpperCase(),
        originName: o?.name || params.origin,
        destinationName: d?.name || params.destination,
        departDate: params.departDate,
        returnDate,
        adults,
        currency,
    };
    const compare = o && d ? compareLinks({ origin: o.code, destination: d.code, departDate: params.departDate, returnDate, adults }, params.surface) : [];

    let options: FlightOption[] = [];
    let calendar: CalendarDay[] = [];
    let monthDays: CalendarDay[] = [];
    let sources: string[] = [];

    if (!travelpayoutsConfigured() && !duffelConfigured()) {
        warnings.push('Live flight prices are not set up yet. Use the comparison links below.');
    } else if (o && d) {
        const q = { origin: o.code, destination: d.code, departDate: params.departDate, returnDate, adults, currency };
        const key = `fs:v1:${q.origin}:${q.destination}:${q.departDate}:${q.returnDate || '-'}:${adults}:${currency}`;
        const [raw, month] = await Promise.all([
            cached(key, SEARCH_TTL_MS, () => searchProviders(q)),
            travelpayoutsConfigured() ? monthTickets(q).catch(() => []) : Promise.resolve([]),
        ]);
        if (raw) {
            sources = raw.sources;
            options = rankFlights(
                raw.flights.map(({ bookUrl, ...f }) => ({
                    ...f,
                    book: partnerLink(bookUrl, params.surface) || compare[0],
                })),
            ).slice(0, MAX_RESULTS);
        } else {
            warnings.push('No flights found for these dates. Try nearby dates or the comparison links below.');
        }
        monthDays = cheapestByDay(month, params.departDate, returnDate);
        calendar = nearbyDays(monthDays, params.departDate);
    }

    return {
        query,
        options,
        analysis: analyzeFlights(options, { currency, departDate: params.departDate, calendar, monthDays }),
        compare,
        meta: {
            sources,
            live: options.some((f) => f.isLive),
            warnings,
            generatedAt: new Date().toISOString(),
        },
    };
}

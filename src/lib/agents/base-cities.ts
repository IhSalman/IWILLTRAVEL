/**
 * Agent 0b: Base cities for country / region trips.
 *
 * "7 days in Japan" is planned as a few verified base cities, each with its own
 * boundary, instead of one huge area. The LLM only proposes candidate city
 * names; every candidate is resolved on Google Maps and must be in the same
 * country and inside the region. Candidates are ranked by how many verified,
 * well-rated attractions they have, given days, and ordered geographically.
 *
 * The selection helpers are pure and unit-tested in base-cities.test.ts.
 */
import { z } from 'zod';
import { generateStructuredWithRetry, type UsageContext } from '@/utils/ai-config';
import { resolveDestinationText } from '@/lib/geo/destination-api';
import type { ResolvedDestination } from '@/lib/geo/destination';
import { bufferViewport, checkPlace, inViewport, meetsQualityFloor, bayesianRating } from '@/lib/geo/geo-gate';
import { haversineKm } from './geo-cluster';
import { searchPlacesInArea } from '@/app/api/agent-itinerary/tools';

export interface BaseCity {
    destination: ResolvedDestination;
    days: number;
    /** 0-based index of the city's first trip day. */
    startDayIdx: number;
    score: number;
}

/** How many base cities suit a trip: about one per 3 days, at most 3, never under 2 days each. */
export function cityCountFor(days: number): number {
    if (days < 4) return 1;
    return Math.max(1, Math.min(3, Math.round(days / 3), Math.floor(days / 2)));
}

/** Split days across cities (best first gets the remainder), at least 2 each. */
export function splitDays(days: number, count: number): number[] {
    const n = Math.max(1, Math.min(count, Math.floor(days / 2) || 1));
    const base = Math.floor(days / n);
    return Array.from({ length: n }, (_, i) => base + (i < days - base * n ? 1 : 0));
}

/** Nearest-neighbour visiting order starting from the best-ranked city. */
export function orderCities<T extends { destination: { center: { lat: number; lng: number } } }>(cities: T[]): T[] {
    if (cities.length <= 2) return cities;
    const [first, ...rest] = cities;
    const out = [first];
    while (rest.length) {
        const last = out[out.length - 1].destination.center;
        let bi = 0;
        rest.forEach((c, i) => {
            if (haversineKm(last, c.destination.center) < haversineKm(last, rest[bi].destination.center)) bi = i;
        });
        out.push(rest.splice(bi, 1)[0]);
    }
    return out;
}

/** Bases closer than this to a better base are day trips (e.g. Sintra from Lisbon), not bases. */
export const MIN_BASE_DISTANCE_KM = 50;

/** Best-scored cities first, skipping any within MIN_BASE_DISTANCE_KM of one already chosen. */
export function pickBases<T extends { score: number; destination: { center: { lat: number; lng: number } } }>(scored: T[], count: number): T[] {
    const out: T[] = [];
    for (const c of [...scored].filter((x) => x.score > 0).sort((a, b) => b.score - a.score)) {
        if (out.some((o) => haversineKm(o.destination.center, c.destination.center) < MIN_BASE_DISTANCE_KM)) continue;
        out.push(c);
        if (out.length >= count) break;
    }
    return out;
}

const CandidatesSchema = z.object({ cities: z.array(z.object({ name: z.string().min(2) })).min(1) });

/** Attraction quality inside a city's boundary (same search Agent 1 runs, so it is cached for it). */
async function cityScore(city: ResolvedDestination): Promise<number> {
    const places = await searchPlacesInArea({
        textQuery: `top tourist attractions in ${city.name}`,
        includedType: 'tourist_attraction',
        pages: 2,
        rect: city.viewport,
        regionCode: city.countryCode,
    }).catch(() => []);
    const good = places.filter((p) => checkPlace(p, city).ok && meetsQualityFloor(p, 'attraction'));
    return good.reduce((s, p) => s + bayesianRating(p.rating, p.totalRatings) * Math.log10(10 + p.totalRatings), 0);
}

export async function planBaseCities(params: {
    region: ResolvedDestination;
    days: number;
    interests: string[];
    usage?: UsageContext;
}): Promise<BaseCity[] | null> {
    const { region, days, interests } = params;
    const count = cityCountFor(days);

    let names: string[] = [];
    try {
        const result = await generateStructuredWithRetry(
            `List up to 6 cities or towns in ${region.label} that make the best bases for a ${days}-day trip` +
                ` for travellers interested in ${interests.join(', ') || 'sightseeing and culture'}.` +
                ` Only real cities inside ${region.label}. Return ONLY JSON: {"cities":[{"name":"City"}]}`,
            CandidatesSchema,
            { role: 'planner', maxRetries: 1, usage: params.usage },
        );
        names = result.data.cities.map((c) => c.name.trim()).filter(Boolean).slice(0, 6);
    } catch (err: any) {
        console.warn('[Agent 0b: Base cities] Candidate list failed:', err.message);
        return null;
    }

    // Resolve every name on Google; keep only cities in the same country and inside the region.
    const area = bufferViewport(region.viewport, 0.05);
    const resolved = await Promise.all(
        names.map(async (name) => {
            const r = await resolveDestinationText(`${name}, ${region.country}`).catch(() => null);
            if (r?.status !== 'resolved') return null;
            const d = r.destination;
            if (d.kind !== 'city' || d.countryCode !== region.countryCode || !inViewport(d.center, area)) return null;
            return d;
        }),
    );
    const unique = new Map<string, ResolvedDestination>();
    for (const d of resolved) if (d && !unique.has(d.placeId)) unique.set(d.placeId, d);
    if (!unique.size) return null;

    const scored = await Promise.all(Array.from(unique.values()).map(async (d) => ({ destination: d, score: await cityScore(d) })));
    const best = pickBases(scored, count);
    if (!best.length) return null;

    const ordered = orderCities(best);
    const split = splitDays(days, ordered.length);
    // Best-ranked city gets the most days, wherever it falls in the route.
    const byScore = [...ordered].sort((a, b) => b.score - a.score);
    const daysFor = new Map(byScore.map((c, i) => [c.destination.placeId, split[i]] as [string, number]));

    let start = 0;
    return ordered.map((c) => {
        const n = daysFor.get(c.destination.placeId) || 1;
        const out = { destination: c.destination, days: n, startDayIdx: start, score: Math.round(c.score) };
        start += n;
        return out;
    });
}

/**
 * Turns the planner LLM's output into a plan that only uses verified venues.
 *
 * The LLM sees venues as short IDs ("V12 – Mercado Central (market)") and
 * answers with IDs. Here every answer is resolved by ID (or by an exact name,
 * never a substring), duplicates across days are removed, unknown picks are
 * replaced by the nearest unused venue in that day's area, thin days are
 * topped up and spread-out days repaired. The day's city and area labels come
 * from Google address data, not from the LLM.
 *
 * Pure functions, no I/O — unit-tested in plan-grounding.test.ts.
 */
import type { PlanDay, PoolVenue } from '@/app/api/agent-itinerary/types';
import { foldText } from '@/lib/geo/destination';
import { centroidOf, nearestUnused, repairDay, type LatLng, type VenueCluster } from './geo-cluster';

export interface VenueIndex {
    byVid: Map<string, PoolVenue>;
    byName: Map<string, PoolVenue>;
    byLowerName: Map<string, PoolVenue>;
}

export function indexVenues(venues: PoolVenue[]): VenueIndex {
    const byVid = new Map<string, PoolVenue>();
    const byName = new Map<string, PoolVenue>();
    const byLowerName = new Map<string, PoolVenue>();
    for (const v of venues) {
        byVid.set(v.vid.toUpperCase(), v);
        byName.set(foldText(v.name), v);
        byLowerName.set(v.name.toLowerCase(), v);
    }
    return { byVid, byName, byLowerName };
}

/** "V12", "V12 – Mercado Central", or the exact venue name. Never a partial name. */
export function resolveVenueRef(ref: string, idx: VenueIndex): PoolVenue | null {
    const m = ref.match(/\bV(\d{1,3})\b/i);
    if (m) {
        const v = idx.byVid.get(`V${m[1]}`);
        if (v) return v;
    }
    const withoutId = ref.replace(/^\s*V\d{1,3}\s*[-–—:.)]*\s*/i, '');
    return idx.byName.get(foldText(withoutId)) ?? null;
}

/** Most frequent non-empty value, ties broken by first seen. */
function mode(values: string[]): string {
    const counts = new Map<string, number>();
    for (const v of values) if (v) counts.set(v, (counts.get(v) || 0) + 1);
    let best = '';
    let bestN = 0;
    counts.forEach((n, v) => {
        if (n > bestN) [best, bestN] = [v, n];
    });
    return best;
}

export interface LlmPlanDay {
    day: number;
    city?: string;
    neighborhood?: string;
    neighborhoodDescription?: string;
    activities: string[];
    transitNote?: string;
}

export interface GroundPlanParams {
    llmPlan: LlmPlanDay[];
    venues: PoolVenue[];
    dayAreas: VenueCluster[];
    destination: { name: string; kind: string; center: LatLng };
    minPerDay: number;
    maxSpreadKm: number;
    dates?: (string | undefined)[];
}

export interface GroundPlanStats {
    replacedUnknown: number;
    removedDuplicates: number;
    toppedUp: number;
    repairedDays: number;
    replacedFarStops: number;
}

export function groundPlan(p: GroundPlanParams): { plan: PlanDay[]; stats: GroundPlanStats } {
    const idx = indexVenues(p.venues);
    const used = new Set<string>(); // lower-case names, as geo-cluster expects
    const stats: GroundPlanStats = { replacedUnknown: 0, removedDuplicates: 0, toppedUp: 0, repairedDays: 0, replacedFarStops: 0 };

    // Pass 1: claim every valid pick (first use wins), leaving gaps for unknown/repeated ones,
    // so a replacement can never steal a venue the planner chose explicitly.
    const slots: (PoolVenue | null)[][] = p.llmPlan.map((day) =>
        (day.activities || []).map((ref) => {
            const v = resolveVenueRef(ref, idx);
            if (v && !used.has(v.name.toLowerCase())) {
                used.add(v.name.toLowerCase());
                return v;
            }
            if (v) stats.removedDuplicates++;
            else stats.replacedUnknown++;
            return null;
        }),
    );

    // Pass 2: fill gaps with the nearest unused venue to that day's area.
    const days: PoolVenue[][] = slots.map((daySlots, i) => {
        const centre = p.dayAreas[i]?.centroid ?? p.destination.center;
        const out: PoolVenue[] = [];
        for (const v of daySlots) {
            if (v) {
                out.push(v);
                continue;
            }
            const sub = nearestUnused(centre, p.venues, used) as PoolVenue | null;
            if (sub) {
                used.add(sub.name.toLowerCase());
                out.push(sub);
            }
        }
        return out;
    });

    // Thin days: top up with the nearest unused venues to that day's stops (or area).
    days.forEach((stops, i) => {
        const centre = centroidOf(stops) ?? p.dayAreas[i]?.centroid ?? p.destination.center;
        while (stops.length < p.minPerDay) {
            const v = nearestUnused(centre, p.venues, used) as PoolVenue | null;
            if (!v) break;
            used.add(v.name.toLowerCase());
            stops.push(v);
            stats.toppedUp++;
        }
    });

    // Spread repair: swap stops too far from the day's centre for nearer unused venues.
    const repaired = days.map((stops, i) => {
        const fix = repairDay({
            activities: stops.map((v) => v.name),
            lookup: (n) => idx.byLowerName.get(n.toLowerCase()),
            pool: p.venues,
            used,
            maxKm: p.maxSpreadKm,
            areaCentre: p.dayAreas[i]?.centroid,
        });
        if (fix.replaced.length) {
            stats.repairedDays++;
            stats.replacedFarStops += fix.replaced.length;
        }
        return fix.activities.map((n) => idx.byLowerName.get(n.toLowerCase())).filter((v): v is PoolVenue => !!v);
    });

    const plan: PlanDay[] = repaired.map((stops, i) => {
        const llm = p.llmPlan[i] || ({ day: i + 1, activities: [] } as LlmPlanDay);
        const city = p.destination.kind === 'city' ? p.destination.name : mode(stops.map((v) => v.locality)) || p.destination.name;
        const area = mode(stops.map((v) => v.area));
        return {
            day: i + 1,
            ...(p.dates?.[i] ? { date: p.dates[i] } : {}),
            city,
            neighborhood: area || llm.neighborhood || city,
            neighborhoodDescription: llm.neighborhoodDescription || '',
            activities: stops.map((v) => v.name),
            activityPlaceIds: stops.map((v) => v.placeId),
            transitNote: llm.transitNote || '',
        };
    });

    return { plan, stats };
}

/** Share of LLM picks that are not verified venue IDs/names (for the retry validator). */
export function ungroundedPicks(llmPlan: LlmPlanDay[], idx: VenueIndex): string[] {
    return llmPlan.flatMap((d) => (d.activities || []).filter((a) => !resolveVenueRef(a, idx)));
}

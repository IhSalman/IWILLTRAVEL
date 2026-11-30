/**
 * Trip scheduling (between Agent 6 and Agent 5):
 * 1. Resolve closed-day conflicts with area-bound swaps/replacements.
 * 2. Fetch verified details for any replacement venue (by place ID).
 * 3. Compute real routes in the trip's travel mode (times + route lines).
 * 4. Assign visit windows: visit length by place type, real travel time
 *    between stops, lunch break, opening hours.
 *
 * The result drives meal planning (lunch/dinner anchors), the composer and the map.
 */
import { getVenueHoursForWeekday, optimizeIntraDayActivities, reconcileTemporalSchedule, type ScheduledDay } from '@/lib/agents/temporal-scheduler';
import { haversineKm, maxSpreadForTransport } from '@/lib/agents/geo-cluster';
import { visitMinutesForTypes } from '@/lib/agents/visit-facts';
import { computeDayRoute, googlePlaceDetails, type ComputedLeg, type RouteMode } from '../tools';
import type { AgentInput, PlanResult, PoolVenue, ResearchResult } from '../types';

export type DayRouteLeg = ComputedLeg;

export interface ScheduledStop {
    name: string;
    placeId: string;
    time: string;
    startMin: number;
    endMin: number;
    openingHoursVerified: boolean;
    hoursConflict?: boolean;
    adjustmentNote?: string;
}

export interface TripScheduleDay {
    day: number;
    date?: string;
    weekday: string;
    stops: ScheduledStop[];
    lunchAfterIndex: number;
    /** Legs between consecutive stops (null where no route was found). */
    legs: (DayRouteLeg | null)[];
}

export interface TripSchedule {
    days: TripScheduleDay[];
    auditFixes: string[];
    mode: RouteMode;
}

const DAY_MS = 86_400_000;

/** True when the trip starts within a week, so holiday-aware "next 7 days" hours apply. */
export function startsWithinWeek(startDate?: string, now = Date.now()): boolean {
    if (!startDate) return false;
    const t = new Date(`${startDate}T12:00:00Z`).getTime();
    return Number.isFinite(t) && t - now < 6 * DAY_MS;
}

export function travelModeFor(transport: AgentInput['transport']): RouteMode {
    return transport === 'public' ? 'TRANSIT' : transport === 'rental' ? 'DRIVE' : 'WALK';
}

/** Day end targets by pace, and how many stops a day may hold. */
const PACE: Record<string, { endMin: number; extraStops: number }> = {
    relaxed: { endMin: 16 * 60, extraStops: 1 },
    balanced: { endMin: 17 * 60 + 30, extraStops: 1 },
    cultural: { endMin: 17 * 60 + 30, extraStops: 1 },
    adventure: { endMin: 18 * 60 + 30, extraStops: 2 },
};

/** Adds nearby verified venues to days that end early. Returns how many were added. */
export function fillShortDays(params: {
    days: ScheduledDay[];
    plan: PlanResult;
    pool: PoolVenue[];
    input: AgentInput;
    coordsOf: (name: string) => { lat: number; lng: number } | undefined;
    durationFor: (name: string) => number;
    hoursOf: (name: string) => string[] | undefined;
}): number {
    const { days, plan, pool, input, coordsOf, durationFor, hoursOf } = params;
    const pace = PACE[input.travelStyle] || PACE.balanced;
    const perDay = input.travelStyle === 'relaxed' ? 3 : input.travelStyle === 'adventure' ? 5 : 4;
    const maxStops = perDay + pace.extraStops;
    const maxKm = maxSpreadForTransport(input.transport);
    const used = new Set(plan.plan.flatMap((d) => d.activities.map((a) => a.toLowerCase())));
    let added = 0;

    days.forEach((day, i) => {
        const pDay = plan.plan[i];
        if (!pDay || !day.slots.length) return;
        const names = [...pDay.activities];
        let end = day.slots[day.slots.length - 1].endMin;
        while (end + 45 < pace.endMin && names.length < maxStops) {
            const pts = names.map(coordsOf).filter((c): c is { lat: number; lng: number } => !!c);
            const centre = pts.length ? { lat: pts.reduce((t, p) => t + p.lat, 0) / pts.length, lng: pts.reduce((t, p) => t + p.lng, 0) / pts.length } : null;
            if (!centre) break;
            const next = pool
                .filter((v) => !used.has(v.name.toLowerCase()))
                .filter((v) => !getVenueHoursForWeekday(hoursOf(v.name), day.weekday)?.isClosed)
                .map((v) => ({ v, km: haversineKm(centre, v) }))
                .filter((x) => x.km <= maxKm)
                .sort((a, b) => a.km - b.km)[0]?.v;
            if (!next) break;
            used.add(next.name.toLowerCase());
            names.push(next.name);
            end += 20 + durationFor(next.name);
            added++;
        }
        if (names.length !== pDay.activities.length) {
            // Re-order the grown day so it doesn't zig-zag.
            const { ordered } = optimizeIntraDayActivities(names, (n) => coordsOf(n));
            const idByName = new Map(pool.map((v) => [v.name, v.placeId] as [string, string]));
            pDay.activities = ordered;
            pDay.activityPlaceIds = ordered.map((n) => idByName.get(n) || '');
        }
    });
    return added;
}

export async function scheduleTrip(params: { input: AgentInput; plan: PlanResult; research: ResearchResult }): Promise<TripSchedule> {
    const { input, plan, research } = params;
    const pool: PoolVenue[] = input.discoveredVenues || [];
    const venueByLower = new Map(pool.map((v) => [v.name.toLowerCase(), v] as [string, PoolVenue]));
    const mode = travelModeFor(input.transport);

    const coordsOf = (name: string) => {
        const d = research.placeDetails[name];
        if (typeof d?.lat === 'number' && typeof d?.lng === 'number') return { lat: d.lat, lng: d.lng };
        const v = venueByLower.get(name.toLowerCase());
        return v ? { lat: v.lat, lng: v.lng } : undefined;
    };
    const durationFor = (name: string) => {
        const d = research.placeDetails[name];
        const v = venueByLower.get(name.toLowerCase());
        return visitMinutesForTypes([d?.primaryType, v?.primaryType, ...(d?.types || []), ...(v?.types || [])]);
    };
    const placeIdFor = (name: string) => research.placeDetails[name]?.placeId || venueByLower.get(name.toLowerCase())?.placeId || '';
    const common = {
        startDate: input.startDate,
        placeDetails: research.placeDetails,
        discoveredVenues: pool,
        coordsOf,
        maxSpreadKm: maxSpreadForTransport(input.transport),
        durationFor,
        useNext7DayHours: startsWithinWeek(input.startDate),
        // Arrival days in a new city start after the transfer (+30 min to settle in), never after 15:00.
        dayStartMin: (i: number) => {
            const mins = plan.plan[i]?.arrival?.minutes;
            return mins ? Math.min(15 * 60, 9 * 60 + 30 + mins + 30) : undefined;
        },
    };

    // Details for venues not looked up yet (known place IDs, so no text search).
    const area = input.resolvedDestination?.viewport;
    const fetchMissing = async (names: string[]) => {
        const missing = Array.from(new Set(names)).filter((n) => !research.placeDetails[n]);
        await Promise.all(
            missing.map(async (name) => {
                const v = venueByLower.get(name.toLowerCase());
                const detail = await googlePlaceDetails(name, input.resolvedDestination?.name || input.destination, v?.placeId, area).catch(() => null);
                if (detail) research.placeDetails[name] = detail as any;
            }),
        );
    };

    // Pass 1: closed-day fixes (and provisional times).
    let first = reconcileTemporalSchedule({ planDays: plan.plan, ...common });
    await fetchMissing(first.adjustedDays.flatMap((d) => d.slots.map((s) => s.name)));

    // Short days: with real visit lengths a few stops can end by lunchtime. Top them up with
    // the nearest unused verified venues (same area, not closed that day) up to the pace's end time.
    const added = fillShortDays({ days: first.adjustedDays, plan, pool, input, coordsOf, durationFor, hoursOf: (n) => research.placeDetails[n]?.openingHours });
    if (added) {
        first = reconcileTemporalSchedule({ planDays: plan.plan, ...common });
        await fetchMissing(first.adjustedDays.flatMap((d) => d.slots.map((s) => s.name)));
        first = reconcileTemporalSchedule({ planDays: plan.plan, ...common });
    }

    // Keep the plan in sync (names, dates, place IDs) for later agents.
    const syncPlan = (days: ScheduledDay[]) =>
        plan.plan.forEach((pDay, idx) => {
            const sd = days[idx];
            if (!sd) return;
            pDay.activities = sd.slots.map((s) => s.name);
            pDay.activityPlaceIds = sd.slots.map((s) => placeIdFor(s.name));
            if (sd.date) pDay.date = sd.date;
        });
    syncPlan(first.adjustedDays);

    // Real routes for each day's final order, in the trip's travel mode.
    const routeFor = async (names: string[]) => {
        const stops = names.map((n) => ({ placeId: placeIdFor(n), name: n, ...(coordsOf(n) || { lat: NaN, lng: NaN }) }));
        if (stops.length < 2 || stops.some((s) => !Number.isFinite(s.lat))) return [] as (DayRouteLeg | null)[];
        return computeDayRoute(stops, mode).catch(() => [] as (DayRouteLeg | null)[]);
    };
    const routed = await Promise.all(first.adjustedDays.map((d) => routeFor(d.slots.map((s) => s.name))));
    const legByPair = new Map<string, DayRouteLeg>();
    routed.forEach((legs, di) =>
        legs.forEach((leg, i) => {
            const slots = first.adjustedDays[di].slots;
            if (leg) legByPair.set(`${slots[i].name}→${slots[i + 1].name}`, leg);
        }),
    );

    // Pass 2: visit windows from real travel times.
    const second = legByPair.size
        ? reconcileTemporalSchedule({ planDays: plan.plan, ...common, legMinutes: (_d, from, to) => legByPair.get(`${from}→${to}`)?.minutes })
        : first;
    syncPlan(second.adjustedDays);

    const days: TripScheduleDay[] = await Promise.all(
        second.adjustedDays.map(async (d: ScheduledDay) => {
            const names = d.slots.map((s) => s.name);
            let legs = names.slice(0, -1).map((n, i) => legByPair.get(`${n}→${names[i + 1]}`) ?? null);
            // The order changed after routing (rare): route the final order instead.
            if (legs.some((l) => !l) && legByPair.size) {
                const fresh = await routeFor(names);
                if (fresh.length === legs.length) legs = fresh;
            }
            return {
                day: d.day,
                date: d.date,
                weekday: d.weekday,
                lunchAfterIndex: d.lunchAfterIndex,
                stops: d.slots.map((s) => ({
                    name: s.name,
                    placeId: placeIdFor(s.name),
                    time: s.time,
                    startMin: s.startMin,
                    endMin: s.endMin,
                    openingHoursVerified: s.openingHoursVerified,
                    ...(s.hoursConflict ? { hoursConflict: true } : {}),
                    ...(s.adjustmentNote ? { adjustmentNote: s.adjustmentNote } : {}),
                })),
                legs,
            };
        }),
    );

    const auditFixes = Array.from(new Set([...first.auditFixes, ...second.auditFixes]));
    return { days, auditFixes, mode };
}

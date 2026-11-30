/**
 * Multi-city trips (country / region destinations): discovery and planning run
 * per base city, each inside its own boundary, then the days are joined.
 * The first day in each new city is an arrival day: it starts after the
 * transfer (a real Google route between the cities) and has fewer stops.
 */
import { discoveryAgent, planningAgent } from '@/app/api/agent-itinerary/agents';
import { computeDayRoute, type RouteMode } from '@/app/api/agent-itinerary/tools';
import type { AgentInput, DiscoveryResult, PlanDay, PlanResult, PoolVenue, Transfer } from '@/app/api/agent-itinerary/types';
import type { UsageContext } from '@/utils/ai-config';
import type { BaseCity } from './base-cities';

function shiftDate(iso: string | undefined, days: number): string | undefined {
    if (!iso) return undefined;
    const d = new Date(`${iso}T12:00:00Z`);
    if (Number.isNaN(d.getTime())) return iso;
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/** Stops to keep on an arrival day, by transfer length. */
export function arrivalDayStops(transferMinutes: number | undefined, perDay: number): number {
    if (transferMinutes === undefined) return Math.max(1, perDay - 2);
    if (transferMinutes <= 90) return Math.max(1, perDay - 1);
    if (transferMinutes <= 240) return 2;
    return 1;
}

export async function discoverAndPlanCities(params: {
    input: AgentInput;
    cities: BaseCity[];
    usage?: UsageContext;
}): Promise<{ discovery: DiscoveryResult; plan: PlanResult; perCity: { city: BaseCity; venues: number; error?: string }[] }> {
    const { input, cities, usage } = params;

    const results = await Promise.all(
        cities.map(async (city, ci) => {
            const cityInput: AgentInput = {
                ...input,
                resolvedDestination: city.destination,
                days: city.days,
                startDate: shiftDate(input.startDate, city.startDayIdx),
            };
            const discovery = await discoveryAgent(cityInput);
            // Venue IDs are per city; prefix them so they stay unique in the joined pool.
            cityInput.discoveredVenues = discovery.venues;
            const plan = await planningAgent(cityInput, usage);
            const venues: PoolVenue[] = discovery.venues.map((v) => ({ ...v, vid: `C${ci + 1}${v.vid}` }));
            return { city, discovery: { ...discovery, venues }, plan };
        }),
    );

    const failed = results.find((r) => r.plan.error);
    if (failed) throw new Error(failed.plan.details || `Could not plan ${failed.city.destination.name}.`);

    // Transfers between consecutive cities (real routes; rental → drive, otherwise public transport).
    const mode: RouteMode = input.transport === 'rental' ? 'DRIVE' : 'TRANSIT';
    const transfers: (Transfer | null)[] = await Promise.all(
        cities.slice(1).map(async (to, i) => {
            const from = cities[i];
            const [leg] = await computeDayRoute(
                [
                    { placeId: from.destination.placeId, ...from.destination.center },
                    { placeId: to.destination.placeId, ...to.destination.center },
                ],
                mode,
            ).catch(() => [null]);
            return {
                fromCity: from.destination.name,
                toCity: to.destination.name,
                mode: leg?.mode ?? mode,
                ...(leg ? { minutes: leg.minutes, distanceKm: leg.distanceKm, transitLines: leg.transitLines, polyline: leg.polyline } : {}),
            };
        }),
    );

    const perDay = input.travelStyle === 'relaxed' ? 3 : input.travelStyle === 'adventure' ? 5 : 4;
    const planDays: PlanDay[] = [];
    results.forEach((r, ci) => {
        r.plan.plan.forEach((d, i) => {
            const day: PlanDay = { ...d, day: r.city.startDayIdx + i + 1, cityPlaceId: r.city.destination.placeId };
            if (ci > 0 && i === 0) {
                const transfer = transfers[ci - 1];
                if (transfer) day.arrival = transfer;
                const keep = arrivalDayStops(transfer?.minutes, perDay);
                day.activities = day.activities.slice(0, keep);
                day.activityPlaceIds = day.activityPlaceIds?.slice(0, keep);
            }
            planDays.push(day);
        });
    });

    const rejected: Record<string, number> = {};
    results.forEach((r) => Object.entries(r.discovery.rejected || {}).forEach(([k, n]) => (rejected[k] = (rejected[k] || 0) + n)));

    return {
        discovery: {
            venues: results.flatMap((r) => r.discovery.venues),
            source: results[0]?.discovery.source || 'Google Places API (New), geofenced',
            timestamp: new Date().toISOString(),
            rejected,
        },
        plan: {
            plan: planDays,
            researchPlan: [],
            details: results.map((r) => `${r.city.destination.name}: ${r.plan.plan.length} day(s) from ${r.discovery.venues.length} verified places`).join('; '),
            _tokens: results[0]?.plan._tokens,
        },
        perCity: results.map((r) => ({ city: r.city, venues: r.discovery.venues.length })),
    };
}

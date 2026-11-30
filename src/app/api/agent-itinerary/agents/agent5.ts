/**
 * Agent 5: Meals & local extras (runs after the day schedule is known)
 *
 * Lunch is picked next to the stop that ends around noon, dinner next to the
 * day's last stop. Every pick is a verified Google restaurant inside the
 * destination, within walking/short-ride distance of that stop, open at that
 * meal time on that weekday, within budget and matching the traveller's diet.
 * Extra experiences are the nearest unused verified venues to the day's stops.
 */

import { restaurantsByText, restaurantsNearby, type RestaurantPlace } from '../tools';
import type { AgentInput, ExperienceDay, ExperienceResult, PlaceSearchResult, PoolVenue, ResearchResult } from '../types';
import type { TripSchedule } from './schedule';
import { mealAnchors, pickMeal, type MealPick, type MealStop } from '@/lib/agents/meal-planner';
import { centroidOf, haversineKm, maxSpreadForTransport } from '@/lib/agents/geo-cluster';
import type { Viewport } from '@/lib/geo/geo-gate';
import { MEAL_RADIUS_M } from '@/lib/geo/verification-config';

function boxAround(c: { lat: number; lng: number }, km: number): Viewport {
    const dLat = km / 111;
    const dLng = km / (111 * Math.max(0.2, Math.cos((c.lat * Math.PI) / 180)));
    return { low: { lat: c.lat - dLat, lng: c.lng - dLng }, high: { lat: c.lat + dLat, lng: c.lng + dLng } };
}

const DIET_QUERY: Record<string, string> = { halal: 'halal restaurant', vegan: 'vegan restaurant', vegetarian: 'vegetarian restaurant' };

async function candidatesNear(stop: MealStop, radiusM: number, dietary: string | undefined): Promise<RestaurantPlace[]> {
    const near = await restaurantsNearby(stop.lat, stop.lng, radiusM);
    if (!dietary || dietary === 'none') return near;
    // Diet-specific places are rarer: search a wider box by name/category as well.
    const byText = await restaurantsByText(DIET_QUERY[dietary], boxAround(stop, (radiusM * 2) / 1000));
    return [...byText, ...near];
}

export async function localExperienceAgent(schedule: TripSchedule, input: AgentInput, research: ResearchResult): Promise<ExperienceResult> {
    console.log('[Agent 5: Meals] Picking lunch and dinner next to each day\'s stops...');
    const dest = input.resolvedDestination;
    if (!schedule.days.length) return { experiences: [], error: 'missing_required_data', details: 'No schedule provided' };
    if (!dest) return { experiences: [], error: 'missing_required_data', details: 'destination was not resolved' };

    const pool: PoolVenue[] = input.discoveredVenues || [];
    const byLower = new Map(pool.map((v) => [v.name.toLowerCase(), v] as [string, PoolVenue]));
    const coordsOf = (name: string) => {
        const d = research.placeDetails[name];
        if (typeof d?.lat === 'number' && typeof d?.lng === 'number') return { lat: d.lat, lng: d.lng };
        const v = byLower.get(name.toLowerCase());
        return v ? { lat: v.lat, lng: v.lng } : null;
    };

    const radiusM = MEAL_RADIUS_M[input.transport];
    const usedRestaurants = new Set<string>();
    const plannedNames = new Set(schedule.days.flatMap((d) => d.stops.map((s) => s.name.toLowerCase())));
    const usedExtras = new Set<string>();
    let missingMeals = 0;

    // Days run in sequence so restaurants are not repeated across days.
    const experiences: ExperienceDay[] = [];
    for (const day of schedule.days) {
        const stops: MealStop[] = day.stops
            .map((s) => ({ s, c: coordsOf(s.name) }))
            .filter((x): x is { s: (typeof day.stops)[number]; c: { lat: number; lng: number } } => !!x.c)
            .map(({ s, c }) => ({ name: s.name, lat: c.lat, lng: c.lng, startMin: s.startMin, endMin: s.endMin }));
        const lunchIdx = day.lunchAfterIndex >= 0 ? stops.findIndex((s) => s.name === day.stops[day.lunchAfterIndex]?.name) : -1;
        const anchors = mealAnchors(stops, lunchIdx);
        const notes: string[] = [];

        const pick = async (kind: 'lunch' | 'dinner'): Promise<MealPick | null> => {
            const anchor = anchors[kind];
            if (!anchor) return null;
            const common = { kind, anchor, weekday: day.weekday, fence: dest, budget: input.budget, dietary: input.dietary, used: usedRestaurants };
            let result = pickMeal({ ...common, candidates: await candidatesNear(anchor.stop, radiusM, input.dietary), radiusM: input.dietary && input.dietary !== 'none' ? radiusM * 2 : radiusM });
            if (!result) {
                // Widen once before giving up.
                result = pickMeal({ ...common, candidates: await candidatesNear(anchor.stop, radiusM * 2, input.dietary), radiusM: radiusM * 2.5 });
            }
            if (!result) {
                missingMeals++;
                const diet = input.dietary && input.dietary !== 'none' ? `${input.dietary} ` : '';
                notes.push(`No verified ${diet}restaurant open for ${kind} was found near ${anchor.stop.name}.`);
            }
            return result;
        };

        const lunch = await pick('lunch');
        const dinner = await pick('dinner');

        // Extras: nearest unused verified venues to the day's stops (no extra API calls).
        const centre = centroidOf(stops);
        const maxKm = maxSpreadForTransport(input.transport);
        const extras: PlaceSearchResult[] = centre
            ? pool
                  .filter((v) => !plannedNames.has(v.name.toLowerCase()) && !usedExtras.has(v.placeId))
                  .map((v) => ({ v, km: haversineKm(centre, v) }))
                  .filter((x) => x.km <= maxKm)
                  .sort((a, b) => a.km - b.km)
                  .slice(0, 2)
                  .map(({ v }) => {
                      usedExtras.add(v.placeId);
                      return {
                          name: v.name,
                          address: v.address,
                          rating: v.rating,
                          totalRatings: v.totalRatings,
                          priceLevel: null,
                          types: v.types,
                          lat: v.lat,
                          lng: v.lng,
                          placeId: v.placeId,
                          googleMapsUri: v.googleMapsUri,
                      };
                  })
            : [];

        const restaurants: PlaceSearchResult[] = [lunch, dinner]
            .filter((m): m is MealPick => !!m)
            .flatMap((m) => [m, ...m.alternates])
            .map((m) => ({
                name: m.name,
                address: m.address,
                rating: m.rating,
                totalRatings: m.totalRatings,
                priceLevel: null,
                types: [],
                lat: m.lat,
                lng: m.lng,
                placeId: m.placeId,
                googleMapsUri: m.googleMapsUri,
            }));

        experiences.push({ day: day.day, activities: extras, restaurants, meals: { lunch, dinner }, notes });
    }

    console.log(`[Agent 5: Meals] ${schedule.days.length} days planned; ${missingMeals} meal slot(s) without a verified option.`);
    return {
        experiences,
        details: missingMeals ? `${missingMeals} meal slot(s) had no verified restaurant nearby.` : 'Lunch and dinner picked next to every day\'s stops.',
    };
}

/**
 * Meal planning: lunch next to the stop that ends around noon, dinner next to
 * the day's last stop. A pick must be a verified restaurant (Geo-Gate), within
 * walking/short-ride distance of its stop, open at that meal time on that
 * weekday, above the quality floor, within budget, and match the diet.
 *
 * Pure functions, no I/O — unit-tested in meal-planner.test.ts.
 */
import type { RestaurantPlace } from '@/app/api/agent-itinerary/tools';
import type { Dietary } from '@/app/api/agent-itinerary/types';
import { haversineKm, type LatLng } from './geo-cluster';
import { getVenueHoursForWeekday, formatMinutesToClock } from './temporal-scheduler';
import { bayesianRating, checkPlace, meetsQualityFloor, normType, type GeoFence } from '@/lib/geo/geo-gate';
import { CHAIN_RE, isFoodType } from '@/lib/geo/verification-config';

/** A real place to eat (not a mall or hotel that happens to contain restaurants). */
export function isEatery(r: { primaryType?: string | null }): boolean {
    return !r.primaryType || isFoodType(r.primaryType);
}

export type MealKind = 'lunch' | 'dinner';

export interface MealOption {
    name: string;
    placeId: string;
    address: string;
    lat: number;
    lng: number;
    rating: number;
    totalRatings: number;
    priceLevel: string | null;
    googleMapsUri: string | null;
    distanceM: number;
    walkMinutes: number;
    /** Verified open at the meal time on that weekday (false = hours not listed). */
    openAtMealTime: boolean;
    dietaryNote?: string;
}

export interface MealPick extends MealOption {
    kind: MealKind;
    /** "13:15" */
    time: string;
    timeMin: number;
    anchorName: string;
    alternates: MealOption[];
}

export interface MealStop {
    name: string;
    lat: number;
    lng: number;
    startMin: number;
    endMin: number;
}

/** When and next to which stop each meal happens. */
export function mealAnchors(stops: MealStop[], lunchAfterIndex: number): { lunch?: { stop: MealStop; timeMin: number }; dinner?: { stop: MealStop; timeMin: number } } {
    if (!stops.length) return {};
    const lunchStop = lunchAfterIndex >= 0 ? stops[lunchAfterIndex] : stops.find((s) => s.endMin >= 11 * 60 + 30) ?? stops[0];
    // The scheduler leaves a lunch gap right after this stop.
    const lunchTime = Math.max(lunchStop.endMin, 11 * 60 + 45);
    const last = stops[stops.length - 1];
    const dinnerTime = Math.max(last.endMin + 30, 19 * 60);
    return {
        lunch: { stop: lunchStop, timeMin: lunchTime },
        dinner: { stop: last, timeMin: dinnerTime },
    };
}

/** Open for at least `minutes` starting at `timeMin` on `weekday`. Unknown hours → null. */
export function openAt(openingHours: string[], weekday: string, timeMin: number, minutes = 45): boolean | null {
    if (!openingHours?.length) return null;
    const h = getVenueHoursForWeekday(openingHours, weekday);
    if (!h) return null;
    if (h.isClosed) return false;
    if (h.is24Hours) return true;
    return h.intervals.some((iv) => iv.openMin <= timeMin && iv.closeMin >= timeMin + minutes);
}

const HALAL_RE = /halal|halaal|حلال/i;
const VEGAN_RE = /vegan/i;
const VEG_RE = /vegetarian|vegan|veggie|plant[- ]based/i;

/** Does a restaurant fit the diet? Returns a note to show, or null when it doesn't fit. */
export function dietaryFit(r: RestaurantPlace, dietary: Dietary | undefined): string | null | undefined {
    if (!dietary || dietary === 'none') return undefined;
    const text = `${r.name} ${r.types.join(' ')} ${r.primaryType || ''}`;
    if (dietary === 'halal') return HALAL_RE.test(text) ? 'Likely halal — please confirm with the restaurant' : null;
    if (dietary === 'vegan') {
        if (VEGAN_RE.test(text)) return 'Vegan restaurant';
        return r.servesVegetarianFood === true ? 'Vegetarian options — ask about vegan dishes' : null;
    }
    // vegetarian
    if (VEG_RE.test(text)) return 'Vegetarian restaurant';
    return r.servesVegetarianFood === true ? 'Serves vegetarian food' : null;
}

/** Budget fit: budget trips skip expensive places, moderate trips skip very expensive ones. */
export function budgetFit(priceLevel: string | null, budget: string): boolean {
    const p = String(priceLevel || '').toLowerCase();
    if (budget === 'budget') return p !== 'expensive' && p !== 'very_expensive';
    if (budget === 'moderate' || budget === 'custom') return p !== 'very_expensive';
    return true;
}

const WALK_KMH = 4.8;

export function pickMeal(params: {
    kind: MealKind;
    candidates: RestaurantPlace[];
    anchor: { stop: MealStop; timeMin: number };
    weekday: string;
    fence: GeoFence;
    radiusM: number;
    budget: string;
    dietary?: Dietary;
    used: Set<string>;
}): MealPick | null {
    const { kind, candidates, anchor, weekday, fence, radiusM, budget, dietary, used } = params;
    const seen = new Set<string>();

    const scored = candidates
        .filter((r) => {
            if (seen.has(r.placeId) || used.has(r.placeId)) return false;
            seen.add(r.placeId);
            return true;
        })
        .map((r) => {
            const distanceM = Math.round(haversineKm(anchor.stop, r) * 1000);
            return { r, distanceM, open: openAt(r.openingHours, weekday, anchor.timeMin), diet: dietaryFit(r, dietary) };
        })
        .filter(({ r, distanceM, open, diet }) => {
            if (distanceM > radiusM) return false;
            if (!isEatery(r)) return false;
            if (!checkPlace(r, fence).ok) return false;
            if (open === false) return false;
            if (kind === 'lunch' && r.servesLunch === false) return false;
            if (kind === 'dinner' && r.servesDinner === false) return false;
            if (!budgetFit(r.priceLevel, budget)) return false;
            if (diet === null) return false;
            return true;
        });

    // Local places first: international chains only when nothing else fits.
    const local = scored.filter((x) => !CHAIN_RE.test(x.r.name));
    const base = local.length ? local : scored;
    const strict = base.filter((x) => meetsQualityFloor(x.r, 'restaurant'));
    const pool = strict.length ? strict : base.filter((x) => meetsQualityFloor(x.r, 'restaurant', true));

    const value = (x: (typeof pool)[number]) =>
        bayesianRating(x.r.rating, x.r.totalRatings) * Math.log10(10 + x.r.totalRatings) -
        x.distanceM / 400 + // ~0.25 per 100 m
        (x.open === true ? 0.5 : 0); // verified open beats "hours not listed"
    const ranked = pool.sort((a, b) => value(b) - value(a));
    if (!ranked.length) return null;

    const toOption = (x: (typeof ranked)[number]): MealOption => ({
        name: x.r.name,
        placeId: x.r.placeId,
        address: x.r.address,
        lat: x.r.lat,
        lng: x.r.lng,
        rating: x.r.rating,
        totalRatings: x.r.totalRatings,
        priceLevel: x.r.priceLevel,
        googleMapsUri: x.r.googleMapsUri,
        distanceM: x.distanceM,
        walkMinutes: Math.max(1, Math.round((x.distanceM / 1000 / WALK_KMH) * 60)),
        openAtMealTime: x.open === true,
        ...(x.diet ? { dietaryNote: x.diet } : {}),
    });

    const [best, ...rest] = ranked;
    const alternates = rest.slice(0, 2).map(toOption);
    // Only the main pick is reserved; alternates may be suggested again on another day.
    used.add(best.r.placeId);
    return {
        ...toOption(best),
        kind,
        time: formatMinutesToClock(anchor.timeMin),
        timeMin: anchor.timeMin,
        anchorName: anchor.stop.name,
        alternates,
    };
}

export function anchorPoint(stop: MealStop): LatLng {
    return { lat: stop.lat, lng: stop.lng };
}

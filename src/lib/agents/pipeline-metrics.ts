/**
 * Quality metrics for a generated itinerary, used by the eval harness to catch
 * regressions after prompt/model/data changes. Pure function: no I/O.
 *
 * Hard targets: wrongCountryStops = 0, outOfBoundsStops = 0, placeIdCoverage = 1.
 */
import type { FinalItinerary } from '@/app/api/agent-itinerary/types';
import { getVenueHoursForWeekday } from '@/lib/agents/temporal-scheduler';
import { daySpreadKm, type LatLng } from '@/lib/agents/geo-cluster';
import { checkPlace } from '@/lib/geo/geo-gate';

export interface ItineraryMetrics {
    daysRequested: number;
    daysGenerated: number;
    stops: number;
    /** Stops that came from the verified venue pool (by place ID). */
    groundingRate: number;
    /** Stops whose final verification status is "verified". */
    verifiedDetailsRate: number;
    /** Stops with a Google place ID. */
    placeIdCoverage: number;
    /** Stops outside the destination's country (must be 0). */
    wrongCountryStops: number;
    /** Stops outside the destination's boundary (must be 0). */
    outOfBoundsStops: number;
    /** The same place on more than one day (should be 0). */
    duplicateStops: number;
    /** Stops with known opening hours. */
    hoursKnownRate: number;
    /** Stops scheduled on a weekday the venue is closed (should be 0). */
    closedConflicts: number;
    meals: number;
    /** Meals within the walking/short-ride radius of their stop. */
    mealsNearStopRate: number;
    /** Meals confirmed open at the planned time. */
    mealsOpenAtTimeRate: number;
    /** Legs between consecutive stops that have real travel times. */
    routeLegCoverage: number;
    /** Legs that also have a drawable route line. */
    routeLineCoverage: number;
    avgDaySpreadKm: number;
    maxDaySpreadKm: number;
    avgTransitMinutes: number | null;
}

const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const MEAL_NEAR_M = 2000;

export function computeItineraryMetrics(itinerary: FinalItinerary, daysRequested: number): ItineraryMetrics {
    const days = Array.isArray(itinerary?.days) ? itinerary.days : [];
    const pool = new Set((itinerary?.blackboardState?.truthPool || []).map((v: any) => v?.placeId).filter(Boolean));
    const dest = itinerary?.blackboardState?.destination;

    let stops = 0, grounded = 0, verified = 0, withPlaceId = 0, wrongCountry = 0, outOfBounds = 0, duplicates = 0;
    let hoursKnown = 0, closedConflicts = 0, meals = 0, mealsNear = 0, mealsOpen = 0, legs = 0, legsTimed = 0, legsLine = 0;
    const seen = new Set<string>();
    const spreads: number[] = [];
    const transits: number[] = [];

    for (const day of days) {
        const acts = Array.isArray(day.activities) ? day.activities : [];
        const located: LatLng[] = [];
        for (const a of acts) {
            stops++;
            if (a.placeId) {
                withPlaceId++;
                if (pool.has(a.placeId)) grounded++;
                if (seen.has(a.placeId)) duplicates++;
                seen.add(a.placeId);
            }
            if (a.verification?.status === 'verified') verified++;
            if (a.verification && !a.verification.checks.includes('in_country')) wrongCountry++;
            if (dest && typeof a.lat === 'number' && typeof a.lng === 'number') {
                if (!checkPlace({ lat: a.lat, lng: a.lng, countryCode: dest.countryCode }, dest).checks.includes('in_area')) outOfBounds++;
            } else if (dest) {
                outOfBounds++;
            }
            if (Array.isArray(a.openingHours) && a.openingHours.length > 0) {
                hoursKnown++;
                if (day.weekday && getVenueHoursForWeekday(a.openingHours, day.weekday)?.isClosed) closedConflicts++;
            }
            if (typeof a.lat === 'number' && typeof a.lng === 'number') located.push({ lat: a.lat, lng: a.lng });
            if (typeof a.transitToNextMinutes === 'number') transits.push(a.transitToNextMinutes);
        }
        if (located.length >= 2) spreads.push(daySpreadKm(located));

        for (const m of [day.meals?.lunch, day.meals?.dinner]) {
            if (!m) continue;
            meals++;
            if (m.distanceM <= MEAL_NEAR_M) mealsNear++;
            if (m.openAtMealTime) mealsOpen++;
        }
        const dayLegs = day.route?.legs || [];
        legs += Math.max(0, acts.length - 1);
        legsTimed += dayLegs.filter((l) => l && typeof l.minutes === 'number').length;
        legsLine += dayLegs.filter((l) => l?.polyline).length;
    }

    const rate = (n: number, of = stops) => (of ? round(n / of, 3) : 0);
    return {
        daysRequested,
        daysGenerated: days.length,
        stops,
        groundingRate: rate(grounded),
        verifiedDetailsRate: rate(verified),
        placeIdCoverage: rate(withPlaceId),
        wrongCountryStops: wrongCountry,
        outOfBoundsStops: outOfBounds,
        duplicateStops: duplicates,
        hoursKnownRate: rate(hoursKnown),
        closedConflicts,
        meals,
        mealsNearStopRate: rate(mealsNear, meals),
        mealsOpenAtTimeRate: rate(mealsOpen, meals),
        routeLegCoverage: rate(legsTimed, legs),
        routeLineCoverage: rate(legsLine, legs),
        avgDaySpreadKm: spreads.length ? round(spreads.reduce((s, x) => s + x, 0) / spreads.length) : 0,
        maxDaySpreadKm: spreads.length ? round(Math.max(...spreads)) : 0,
        avgTransitMinutes: transits.length ? round(transits.reduce((s, x) => s + x, 0) / transits.length, 1) : null,
    };
}

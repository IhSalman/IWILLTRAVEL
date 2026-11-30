/**
 * Agent 9: Verifier — the last gate before a traveller sees the itinerary.
 *
 * Re-checks every stop and meal:
 *  - has a Google place ID and verified coordinates,
 *  - is in the destination's country and inside its boundary,
 *  - is still operating,
 *  - is not closed on that day (when hours are known),
 *  - is not repeated on another day,
 *  - is not far away from the rest of its day.
 * Failing stops are replaced by the nearest unused verified venue in the same
 * area; if there is none, they are dropped. The result is a QualityReport with
 * real counts, which replaces the hard-coded "verified" badges.
 *
 * Pure: no I/O. Unit-tested in verifier.test.ts.
 */
import type { FinalActivity, FinalItinerary, PoolVenue, QualityReport } from '@/app/api/agent-itinerary/types';
import { centroidOf, haversineKm, maxSpreadForTransport } from './geo-cluster';
import { getVenueHoursForWeekday } from './temporal-scheduler';
import { checkPlace, hasCoordinates, type GeoFence } from '@/lib/geo/geo-gate';
import { costLabel, formatDuration, visitMinutesForTypes } from './visit-facts';
import { MEAL_RADIUS_M } from '@/lib/geo/verification-config';

export interface VerifyContext {
    fence: GeoFence & { label: string };
    transport: 'public' | 'rental' | 'walking';
    pool: PoolVenue[];
    now?: Date;
}

function activityProblem(a: FinalActivity, fence: GeoFence, weekday: string | undefined, seen: Set<string>): string | null {
    if (!a.placeId) return 'no_place_id';
    if (seen.has(a.placeId)) return 'duplicate';
    if (!hasCoordinates({ lat: a.lat, lng: a.lng })) return 'no_coordinates';
    const checks = a.verification?.checks || [];
    // Country comes from Google address data recorded by the composer.
    if (!checks.includes('in_country')) return 'wrong_or_unknown_country';
    const gate = checkPlace({ lat: a.lat, lng: a.lng, countryCode: fence.countryCode }, fence);
    if (!gate.checks.includes('in_area')) return 'outside_area';
    if (!checks.includes('operational')) return 'not_operational';
    if (weekday && getVenueHoursForWeekday(a.openingHours, weekday)?.isClosed) return 'closed_on_day';
    return null;
}

function replacementFrom(v: PoolVenue, original: FinalActivity, checkedAt: string, reason: string): FinalActivity {
    const minutes = visitMinutesForTypes([v.primaryType, ...v.types]);
    return {
        time: original.time,
        title: v.name,
        placeId: v.placeId,
        googleMapsUri: v.googleMapsUri,
        verification: { status: 'verified', sources: v.verification.sources, checks: v.verification.checks, checkedAt },
        description: v.wiki?.description || '',
        highlights: [],
        photoUrl: null,
        editorialSummary: '',
        duration: formatDuration(minutes),
        cost: costLabel(v.priceLevel),
        tip: `Replaces "${original.title}" (${reason.replace(/_/g, ' ')}). Check opening hours before you go.`,
        category: (v.primaryType || '').replace(/_/g, ' '),
        rating: v.rating,
        totalRatings: v.totalRatings,
        address: v.address,
        openingHours: [],
        openingHoursVerified: false,
        source: 'Google Maps',
        transportNote: '',
        bookingUrl: v.googleMapsUri || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(v.name)}&query_place_id=${v.placeId}`,
        lat: v.lat,
        lng: v.lng,
        ...(v.wiki ? { wikipediaUrl: v.wiki.wikipediaUrl, wikiDescription: v.wiki.description } : {}),
    };
}

export function verifyItinerary(it: FinalItinerary, ctx: VerifyContext): QualityReport {
    const checkedAt = (ctx.now ?? new Date()).toISOString();
    const { fence } = ctx;
    const maxSpread = maxSpreadForTransport(ctx.transport);
    const report: QualityReport = {
        checkedAt,
        destination: fence.label,
        stops: 0,
        verifiedStops: 0,
        placeIdCoverage: 0,
        wrongCountryStops: 0,
        outOfAreaStops: 0,
        closedAtTimeStops: 0,
        duplicateStops: 0,
        meals: 0,
        mealsVerifiedOpen: 0,
        mealsDropped: 0,
        routeLegs: 0,
        routeLegsWithTimes: 0,
        replaced: [],
        dropped: [],
    };

    const seen = new Set<string>();
    const used = new Set<string>(it.days.flatMap((d) => d.activities.map((a) => a.placeId).filter((x): x is string => !!x)));

    for (const day of it.days) {
        // The day's centre uses only stops inside the destination, so one far-away stop
        // cannot drag it off and make the good stops look out of place.
        const located = day.activities.filter(
            (a) => hasCoordinates({ lat: a.lat, lng: a.lng }) && checkPlace({ lat: a.lat, lng: a.lng, countryCode: fence.countryCode }, fence).checks.includes('in_area'),
        ) as (FinalActivity & { lat: number; lng: number })[];
        const centre = centroidOf(located);
        const kept: FinalActivity[] = [];

        for (const a of day.activities) {
            let problem = activityProblem(a, fence, day.weekday, seen);
            if (!problem && centre && located.length >= 3 && haversineKm(centre, { lat: a.lat!, lng: a.lng! }) > maxSpread * 1.5) {
                problem = 'too_far_from_day';
            }
            if (!problem) {
                seen.add(a.placeId!);
                kept.push(a);
                continue;
            }
            if (problem === 'duplicate') report.duplicateStops++;
            if (problem === 'wrong_or_unknown_country') report.wrongCountryStops++;
            if (problem === 'outside_area') report.outOfAreaStops++;
            if (problem === 'closed_on_day') report.closedAtTimeStops++;

            const near = centre ?? fence.center;
            const sub = ctx.pool
                .filter((v) => !used.has(v.placeId) && !seen.has(v.placeId) && checkPlace(v, fence).ok)
                .map((v) => ({ v, km: haversineKm(near, v) }))
                .filter((x) => x.km <= maxSpread)
                .sort((x, y) => x.km - y.km)[0]?.v;
            if (sub) {
                used.add(sub.placeId);
                seen.add(sub.placeId);
                kept.push(replacementFrom(sub, a, checkedAt, problem));
                report.replaced.push({ day: day.day, from: a.title, to: sub.name, reason: problem });
            } else {
                report.dropped.push({ day: day.day, name: a.title, reason: problem });
            }
        }
        day.activities = kept;

        // Meals: verified, inside the area, near their stop, not repeated.
        if (day.meals) {
            for (const kind of ['lunch', 'dinner'] as const) {
                const m = day.meals[kind];
                if (!m) continue;
                const gate = checkPlace({ lat: m.lat, lng: m.lng, countryCode: fence.countryCode }, fence);
                const tooFar = m.distanceM > MEAL_RADIUS_M[ctx.transport] * 2.5;
                if (!m.placeId || !gate.checks.includes('in_area') || tooFar || seen.has(m.placeId)) {
                    day.meals[kind] = null;
                    report.mealsDropped++;
                    report.dropped.push({ day: day.day, name: m.name, reason: tooFar ? 'meal_too_far' : !m.placeId ? 'no_place_id' : 'meal_outside_area' });
                    continue;
                }
                seen.add(m.placeId);
                report.meals++;
                if (m.openAtMealTime) report.mealsVerifiedOpen++;
            }
        }

        // Restaurant/extra links: keep only those inside the destination.
        if (day.dayResources) {
            for (const key of ['whereToEat', 'experiences'] as const) {
                const list = Array.isArray(day.dayResources[key]) ? day.dayResources[key] : [];
                day.dayResources[key] = list.filter(
                    (x: any) => x?.placeId && checkPlace({ lat: x.lat, lng: x.lng, countryCode: fence.countryCode }, fence).checks.includes('in_area'),
                );
            }
        }

        // Legs only make sense between the stops that remain; drop legs whose ends changed.
        if (day.route) {
            const ids = day.activities.map((a) => a.placeId);
            day.route.legs = ids.slice(0, -1).map((from, i) => {
                const leg = day.route!.legs.find((l) => l && l.fromPlaceId === from && l.toPlaceId === ids[i + 1]);
                return leg ?? null;
            });
            report.routeLegs += day.route.legs.length;
            report.routeLegsWithTimes += day.route.legs.filter((l) => l && l.minutes >= 0).length;
        }
    }

    const all = it.days.flatMap((d) => d.activities);
    report.stops = all.length;
    report.verifiedStops = all.filter((a) => a.verification?.status === 'verified').length;
    report.placeIdCoverage = all.length ? Math.round((all.filter((a) => a.placeId).length / all.length) * 1000) / 1000 : 0;

    const openChecked = all.filter((a) => a.openingHoursVerified).length;
    const fixes = report.replaced.length + report.dropped.length;
    it.realityCheck = {
        ...(it.realityCheck || {}),
        physicsCheck:
            `Checked ${report.stops} stops: all inside ${fence.label}; ${openChecked} confirmed open at the planned time` +
            (report.meals ? `; ${report.meals} meals next to that day's stops` : '') +
            (fixes ? `; ${fixes} place(s) replaced or removed by the final check.` : '.'),
    };
    it.qualityReport = report;
    return report;
}

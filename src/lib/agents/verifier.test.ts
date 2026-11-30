/** Verifier: bad stops are replaced from the same area or dropped; the report has real counts. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyItinerary } from './verifier';
import { radiusForViewport } from '@/lib/geo/geo-gate';
import type { FinalActivity, FinalItinerary, PoolVenue } from '@/app/api/agent-itinerary/types';

const vp = { low: { lat: 39.2784, lng: -0.4325 }, high: { lat: 39.5666, lng: -0.2723 } };
const center = { lat: 39.4699, lng: -0.3763 };
const fence = { countryCode: 'ES', center, viewport: vp, radiusKm: radiusForViewport(center, vp, 'city'), kind: 'city' as const, label: 'València, Spain' };
const ok = ['has_coordinates', 'in_area', 'in_country', 'operational', 'visitable_type'];

function act(title: string, placeId: string, lat: number, lng: number, checks = ok, extra: Partial<FinalActivity> = {}): FinalActivity {
    return {
        time: '10:00 AM - 11:00 AM', title, placeId, lat, lng, description: '', highlights: [], photoUrl: null, editorialSummary: '',
        duration: '1 h', cost: 'Check prices on site', tip: '', rating: 4.5, totalRatings: 500, address: '', source: 'Google Maps',
        transportNote: '', openingHours: [], verification: { status: 'verified', sources: ['google_places'], checks, checkedAt: '' }, ...extra,
    };
}

function venue(name: string, placeId: string, lat: number, lng: number): PoolVenue {
    return {
        vid: 'V1', placeId, name, address: '', lat, lng, rating: 4.6, totalRatings: 900, priceLevel: null, primaryType: 'museum',
        types: ['museum'], countryCode: 'ES', locality: 'València', area: '', businessStatus: 'OPERATIONAL', googleMapsUri: null,
        source: 'google_places', score: 1, verification: { status: 'verified', sources: ['google_places'], checks: ok, checkedAt: '' },
    };
}

function trip(activities: FinalActivity[][]): FinalItinerary {
    return {
        title: 't', overview: '', bestTimeToVisit: '', whyThisPlan: [], travelTips: [], localCustoms: [], safetyAdvice: [], budgetTips: [],
        realityCheck: {}, budgetBreakdown: {},
        days: activities.map((a, i) => ({ day: i + 1, weekday: 'Tuesday', theme: '', areaFocus: '', difficulty: 'medium', pace: 'moderate', activities: a, dayResources: {} })),
    };
}

test('verifier: a stop in another country is replaced with the nearest unused verified venue', () => {
    const it = trip([[
        act('Valencia Cathedral', 'a', 39.4755, -0.3753),
        act('Valencia Cathedral (Venezuela)', 'b', 10.18, -68.0, ['has_coordinates', 'operational']),
        act('Mercado Central', 'c', 39.4736, -0.379),
    ]]);
    const pool = [venue('Far Museum', 'far', 39.33, -0.31), venue('La Lonja', 'lonja', 39.4744, -0.3785)];
    const report = verifyItinerary(it, { fence, transport: 'walking', pool });
    assert.deepEqual(it.days[0].activities.map((a) => a.placeId), ['a', 'lonja', 'c']);
    assert.equal(report.wrongCountryStops, 1);
    assert.equal(report.replaced[0].to, 'La Lonja');
    assert.equal(report.stops, 3);
    assert.equal(report.placeIdCoverage, 1);
    assert.match(String(it.realityCheck.physicsCheck), /inside València, Spain/);
});

test('verifier: duplicates and closed-day stops are fixed; without a nearby substitute they are dropped', () => {
    const it = trip([
        [act('Cathedral', 'a', 39.4755, -0.3753), act('Museum', 'm', 39.4770, -0.3770, ok, { openingHours: ['Tuesday: Closed'] })],
        [act('Cathedral again', 'a', 39.4755, -0.3753)],
    ]);
    const report = verifyItinerary(it, { fence, transport: 'walking', pool: [] });
    assert.equal(report.closedAtTimeStops, 1);
    assert.equal(report.duplicateStops, 1);
    assert.equal(report.dropped.length, 2);
    assert.deepEqual(it.days.map((d) => d.activities.length), [1, 0]);
});

test('verifier: a stop without a place ID never passes', () => {
    const it = trip([[act('Mystery spot', '', 39.47, -0.376)]]);
    const report = verifyItinerary(it, { fence, transport: 'walking', pool: [] });
    assert.equal(report.dropped[0].reason, 'no_place_id');
    assert.equal(it.days[0].activities.length, 0);
});

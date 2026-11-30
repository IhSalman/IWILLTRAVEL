/** Planner grounding: IDs only, no substring matches, no duplicates, unknown picks replaced locally. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groundPlan, indexVenues, resolveVenueRef, ungroundedPicks } from './plan-grounding';
import type { PoolVenue } from '@/app/api/agent-itinerary/types';

let n = 0;
function venue(name: string, lat: number, lng: number, area: string, extra: Partial<PoolVenue> = {}): PoolVenue {
    n++;
    return {
        vid: `V${n}`,
        placeId: `pid_${n}`,
        name,
        address: `${name}, Valencia, Spain`,
        lat,
        lng,
        rating: 4.6,
        totalRatings: 1000,
        priceLevel: null,
        primaryType: 'tourist_attraction',
        types: ['tourist_attraction'],
        countryCode: 'ES',
        locality: 'Valencia',
        area,
        businessStatus: 'OPERATIONAL',
        googleMapsUri: null,
        source: 'google_places',
        score: 10,
        verification: { status: 'verified', sources: ['google_places'], checks: [], checkedAt: '' },
        ...extra,
    };
}

// Old town cluster and City of Arts and Sciences cluster (~3 km apart).
const oldTown = [
    venue('Valencia Cathedral', 39.4755, -0.3753, 'Ciutat Vella'),
    venue('Mercado Central', 39.4736, -0.3790, 'Ciutat Vella'),
    venue('La Lonja de la Seda', 39.4744, -0.3785, 'Ciutat Vella'),
    venue('Plaza de la Virgen', 39.4764, -0.3752, 'Ciutat Vella'),
    venue('Museum', 39.4770, -0.3770, 'Ciutat Vella'), // short name: must never steal "Museum of Fine Arts"
];
const arts = [
    venue('Oceanogràfic', 39.4530, -0.3470, 'Quatre Carreres'),
    venue('Hemisfèric', 39.4550, -0.3530, 'Quatre Carreres'),
    venue('Museum of Fine Arts', 39.4790, -0.3720, 'Pla del Real'),
    venue('Turia Gardens', 39.4600, -0.3600, 'Quatre Carreres'),
];
const venues = [...oldTown, ...arts];
const idx = indexVenues(venues);
const dayAreas = [
    { id: 0, centroid: { lat: 39.4754, lng: -0.3770 }, venues: oldTown },
    { id: 1, centroid: { lat: 39.4560, lng: -0.3530 }, venues: arts },
];
const dest = { name: 'Valencia', kind: 'city', center: { lat: 39.4699, lng: -0.3763 } };

test('refs: IDs, "ID – name" and exact names resolve; partial names do not', () => {
    assert.equal(resolveVenueRef('V2', idx)?.name, 'Mercado Central');
    assert.equal(resolveVenueRef('V3 – La Lonja de la Seda', idx)?.name, 'La Lonja de la Seda');
    assert.equal(resolveVenueRef('mercado central', idx)?.name, 'Mercado Central');
    assert.equal(resolveVenueRef('Fine Arts', idx), null);
    assert.equal(resolveVenueRef('Eiffel Tower', idx), null);
    assert.equal(resolveVenueRef('Museum of Fine Arts', idx)?.name, 'Museum of Fine Arts');
});

test('grounding: unknown picks are replaced from the same area, duplicates removed', () => {
    const { plan, stats } = groundPlan({
        llmPlan: [
            { day: 1, activities: ['V1', 'Eiffel Tower', 'V2'] },
            { day: 2, activities: ['V6', 'V1', 'V7'] }, // V1 already used on day 1
        ],
        venues,
        dayAreas,
        destination: dest,
        minPerDay: 3,
        maxSpreadKm: 6,
    });
    assert.equal(stats.replacedUnknown, 1);
    assert.equal(stats.removedDuplicates, 1);
    const all = plan.flatMap((d) => d.activities);
    assert.equal(new Set(all).size, all.length, 'no venue twice');
    assert.ok(!all.includes('Eiffel Tower'));
    // The Eiffel Tower replacement is an old-town venue (nearest to day 1's area).
    assert.ok(oldTown.some((v) => v.name === plan[0].activities[1]));
    // Day 2's duplicate is replaced near day 2's area, not from the old town.
    assert.ok(arts.some((v) => v.name === plan[1].activities[1]), plan[1].activities.join(', '));
    assert.deepEqual(plan[0].activityPlaceIds, plan[0].activities.map((nme) => venues.find((v) => v.name === nme)!.placeId));
});

test('grounding: city and area labels come from Google, thin days are topped up', () => {
    const { plan, stats } = groundPlan({
        llmPlan: [{ day: 1, city: 'Madrid', neighborhood: 'Somewhere', activities: ['V1'] }],
        venues,
        dayAreas: [dayAreas[0]],
        destination: dest,
        minPerDay: 3,
        maxSpreadKm: 6,
    });
    assert.equal(plan[0].city, 'Valencia');
    assert.equal(plan[0].neighborhood, 'Ciutat Vella');
    assert.equal(plan[0].activities.length, 3);
    assert.equal(stats.toppedUp, 2);
});

test('ungroundedPicks lists only picks that are not verified venues', () => {
    assert.deepEqual(ungroundedPicks([{ day: 1, activities: ['V1', 'Atlantis', 'Mercado Central'] }], idx), ['Atlantis']);
});

/** Scheduler: real visit lengths, lunch in the right place, closed days fixed within the area. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileTemporalSchedule } from './temporal-scheduler';
import type { PlanDay, PlaceDetail } from '@/app/api/agent-itinerary/types';

const detail = (name: string, lat: number, lng: number, openingHours: string[] = []): PlaceDetail => ({
    name, address: '', rating: 4.5, totalRatings: 100, summary: '', photoUrl: null, openingHours, types: [], lat, lng,
});
const day = (activities: string[]): PlanDay => ({ day: 1, city: 'València', neighborhood: 'Ciutat Vella', activities });

test('lunch goes before a long stop that would run through midday', () => {
    const { adjustedDays } = reconcileTemporalSchedule({
        planDays: [day(['Cathedral', 'Big Museum', 'Park'])],
        startDate: '2026-12-15', // Tuesday
        placeDetails: {},
        durationFor: (n) => (n === 'Big Museum' ? 180 : n === 'Cathedral' ? 90 : 60),
    });
    const d = adjustedDays[0];
    // Cathedral 09:30–11:00, then 20 min travel → 11:20; the museum would run to 14:20, so lunch first.
    assert.equal(d.lunchAfterIndex, 0);
    assert.equal(d.slots[1].startMin, 11 * 60 + 20 + 60);
});

test('lunch after the stop that ends around noon, and visit lengths follow durationFor', () => {
    const { adjustedDays } = reconcileTemporalSchedule({
        planDays: [day(['A', 'B', 'C'])],
        startDate: '2026-12-15',
        placeDetails: {},
        durationFor: () => 60,
        legMinutes: () => 10,
    });
    const s = adjustedDays[0].slots;
    assert.equal(s[0].endMin - s[0].startMin, 60);
    // A 09:30–10:30, +10+10 → B 10:50–11:50, +20 → 12:10 ≥ 11:45 → lunch after B, C at 13:10.
    assert.equal(adjustedDays[0].lunchAfterIndex, 1);
    assert.equal(s[2].startMin, 13 * 60 + 10);
});

test('a venue closed that day is replaced by the nearest open verified venue in the same area', () => {
    const { adjustedDays, auditFixes } = reconcileTemporalSchedule({
        planDays: [day(['Cathedral', 'Museum'])],
        startDate: '2026-12-14', // Monday
        placeDetails: {
            Cathedral: detail('Cathedral', 39.4755, -0.3753),
            Museum: detail('Museum', 39.477, -0.377, ['Monday: Closed', 'Tuesday: 10:00 AM – 7:00 PM']),
        },
        discoveredVenues: [
            { name: 'Far Palace', lat: 39.60, lng: -0.30 },
            { name: 'La Lonja', lat: 39.4744, lng: -0.3785 },
        ],
        maxSpreadKm: 2.5,
    });
    assert.deepEqual(adjustedDays[0].slots.map((x) => x.name), ['Cathedral', 'La Lonja']);
    assert.ok(auditFixes.some((f) => f.includes('closed on Monday')));
});

test('arrival days start later', () => {
    const { adjustedDays } = reconcileTemporalSchedule({
        planDays: [day(['A'])],
        placeDetails: {},
        dayStartMin: () => 13 * 60,
    });
    assert.equal(adjustedDays[0].slots[0].startMin, 13 * 60);
});

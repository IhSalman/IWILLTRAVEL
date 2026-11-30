/** Base-city selection: how many cities, how days are split, and a sensible visiting order. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cityCountFor, orderCities, pickBases, splitDays } from './base-cities';

test('city count: one city for short trips, at most three', () => {
    assert.equal(cityCountFor(2), 1);
    assert.equal(cityCountFor(3), 1);
    assert.equal(cityCountFor(5), 2);
    assert.equal(cityCountFor(7), 2);
    assert.equal(cityCountFor(9), 3);
    assert.equal(cityCountFor(21), 3);
});

test('day split: every city gets at least 2 days and all days are used', () => {
    assert.deepEqual(splitDays(7, 2), [4, 3]);
    assert.deepEqual(splitDays(9, 3), [3, 3, 3]);
    assert.deepEqual(splitDays(5, 3), [3, 2]);
    for (const [d, c] of [[4, 2], [10, 3], [6, 3], [13, 3]] as const) {
        const s = splitDays(d, c);
        assert.equal(s.reduce((a, b) => a + b, 0), d);
        assert.ok(s.every((x) => x >= 2));
    }
});

test('order: nearest neighbour from the best city (Tokyo → Kyoto → Osaka, not back and forth)', () => {
    const c = (name: string, lat: number, lng: number) => ({ name, destination: { center: { lat, lng } } });
    const ordered = orderCities([c('Tokyo', 35.68, 139.69), c('Osaka', 34.69, 135.5), c('Kyoto', 35.01, 135.77), c('Hakone', 35.23, 139.1)]);
    assert.deepEqual(ordered.map((x) => x.name), ['Tokyo', 'Hakone', 'Kyoto', 'Osaka']);
});

test('bases: a nearby day-trip town is not a second base (Sintra next to Lisbon)', () => {
    const c = (name: string, score: number, lat: number, lng: number) => ({ name, score, destination: { center: { lat, lng } } });
    const picked = pickBases([c('Sintra', 900, 38.80, -9.38), c('Lisbon', 1000, 38.72, -9.14), c('Porto', 700, 41.15, -8.61), c('Nowhere', 0, 40, -8)], 2);
    assert.deepEqual(picked.map((x) => x.name), ['Lisbon', 'Porto']);
});

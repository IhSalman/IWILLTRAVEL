/** Day route links respect Google's waypoint limits and the trip's travel mode. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayRouteLinks, travelModeParam } from './route-links';

const stops = Array.from({ length: 6 }, (_, i) => ({ lat: 39.47 + i * 0.001, lng: -0.37, seq: i + 1 }));

test('desktop walking day fits one link with all waypoints', () => {
    const links = dayRouteLinks(stops, 'WALK', false);
    assert.equal(links.length, 1);
    assert.match(links[0].href, /travelmode=walking/);
    assert.equal(decodeURIComponent(links[0].href.split('waypoints=')[1].split('&')[0]).split('|').length, 4);
});

test('mobile splits into parts of at most 3 waypoints that share end stops', () => {
    const links = dayRouteLinks(stops, 'DRIVE', true);
    assert.equal(links.length, 2);
    assert.equal(links[0].label, 'Stops 1–5');
    assert.equal(links[1].label, 'Stops 5–6');
    assert.match(links[0].href, /travelmode=driving/);
});

test('public transport links have no waypoints (one per leg)', () => {
    const links = dayRouteLinks(stops, 'TRANSIT', false);
    assert.equal(links.length, 5);
    assert.ok(links.every((l) => !l.href.includes('waypoints=') && l.href.includes('travelmode=transit')));
});

test('travel mode mapping', () => {
    assert.equal(travelModeParam('DRIVE'), 'driving');
    assert.equal(travelModeParam(undefined), 'walking');
});

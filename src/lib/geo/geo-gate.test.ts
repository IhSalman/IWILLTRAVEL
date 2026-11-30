/** Geo-Gate: wrong country, outside the area, closed businesses and non-visitable types are rejected. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bufferViewport, checkPlace, inViewport, isVisitableType, meetsQualityFloor, radiusForViewport, type GeoFence } from './geo-gate';

// Valencia, Spain (viewport roughly as Google returns it for the locality).
const valenciaViewport = { low: { lat: 39.2784, lng: -0.4325 }, high: { lat: 39.5666, lng: -0.2723 } };
const valenciaCenter = { lat: 39.4699, lng: -0.3763 };
const VALENCIA: GeoFence = {
    countryCode: 'ES',
    center: valenciaCenter,
    viewport: valenciaViewport,
    radiusKm: radiusForViewport(valenciaCenter, valenciaViewport, 'city'),
    kind: 'city',
};

test('geo-gate: a sight in Valencia, Spain passes every check', () => {
    const r = checkPlace(
        { lat: 39.4555, lng: -0.3536, countryCode: 'ES', businessStatus: 'OPERATIONAL', primaryType: 'museum', types: ['museum', 'tourist_attraction'] },
        VALENCIA,
    );
    assert.equal(r.ok, true, r.reasons.join(','));
    assert.deepEqual(r.checks.sort(), ['has_coordinates', 'in_area', 'in_country', 'operational', 'visitable_type']);
});

test('geo-gate: same-named place in Valencia, Venezuela is rejected for country and area', () => {
    const r = checkPlace({ lat: 10.162, lng: -68.0077, countryCode: 'VE', primaryType: 'tourist_attraction' }, VALENCIA);
    assert.equal(r.ok, false);
    assert.ok(r.reasons.includes('wrong_country:VE'));
    assert.ok(r.reasons.some((x) => x.startsWith('outside_area')));
});

test('geo-gate: right country but another city (Madrid) is rejected', () => {
    const r = checkPlace({ lat: 40.4138, lng: -3.6921, countryCode: 'ES', primaryType: 'museum' }, VALENCIA);
    assert.equal(r.ok, false);
    assert.ok(r.reasons.some((x) => x.startsWith('outside_area')));
    assert.ok(r.checks.includes('in_country'));
});

test('geo-gate: unknown country is not trusted', () => {
    const r = checkPlace({ lat: 39.4699, lng: -0.3763, primaryType: 'museum' }, VALENCIA);
    assert.equal(r.ok, false);
    assert.ok(r.reasons.includes('country_unknown'));
});

test('geo-gate: closed businesses are rejected, landmarks without status pass', () => {
    const closed = checkPlace({ lat: 39.47, lng: -0.376, countryCode: 'ES', businessStatus: 'CLOSED_PERMANENTLY', primaryType: 'restaurant' }, VALENCIA);
    assert.ok(closed.reasons.includes('not_operational:CLOSED_PERMANENTLY'));
    const landmark = checkPlace({ lat: 39.47, lng: -0.376, countryCode: 'ES', primaryType: 'historical_landmark' }, VALENCIA);
    assert.equal(landmark.ok, true);
});

test('geo-gate: hotels and travel agencies are not stops, but a landmark station is', () => {
    assert.equal(isVisitableType({ primaryType: 'hotel', types: ['hotel', 'lodging'] }), false);
    assert.equal(isVisitableType({ primaryType: 'travel_agency' }), false);
    assert.equal(isVisitableType({ primaryType: 'train_station', types: ['train_station', 'tourist_attraction'] }), true);
    assert.equal(isVisitableType({ types: ['Tourist attraction'] }), true);
    assert.equal(isVisitableType({}), true);
});

test('geo-gate: missing coordinates fail', () => {
    const r = checkPlace({ countryCode: 'ES' }, VALENCIA);
    assert.equal(r.ok, false);
    assert.ok(r.reasons.includes('no_coordinates'));
});

test('geo-gate: viewport buffer widens the box on every side', () => {
    const b = bufferViewport(valenciaViewport, 0.15);
    assert.ok(b.low.lat < valenciaViewport.low.lat && b.high.lat > valenciaViewport.high.lat);
    assert.ok(b.low.lng < valenciaViewport.low.lng && b.high.lng > valenciaViewport.high.lng);
});

test('geo-gate: viewports across the antimeridian (Fiji) work', () => {
    const fiji = { low: { lat: -21.0, lng: 176.8 }, high: { lat: -12.4, lng: -178.2 } };
    assert.equal(inViewport({ lat: -17.7, lng: 178.4 }, fiji), true); // Suva side
    assert.equal(inViewport({ lat: -16.5, lng: -179.9 }, fiji), true); // east of 180°
    assert.equal(inViewport({ lat: -17.7, lng: 150.0 }, fiji), false);
});

test('geo-gate: radius is clamped by destination kind', () => {
    const huge = { low: { lat: 30, lng: -10 }, high: { lat: 45, lng: 5 } };
    assert.equal(radiusForViewport({ lat: 37.5, lng: -2.5 }, huge, 'city'), 35);
    const tiny = { low: { lat: 62.88, lng: 27.66 }, high: { lat: 62.9, lng: 27.7 } };
    assert.equal(radiusForViewport({ lat: 62.89, lng: 27.68 }, tiny, 'city'), 8);
});

test('quality floor: rating and review count, with a lower review floor for small towns', () => {
    assert.equal(meetsQualityFloor({ rating: 4.6, totalRatings: 1200 }, 'attraction'), true);
    assert.equal(meetsQualityFloor({ rating: 3.9, totalRatings: 5000 }, 'attraction'), false);
    assert.equal(meetsQualityFloor({ rating: 4.5, totalRatings: 25 }, 'attraction'), false);
    assert.equal(meetsQualityFloor({ rating: 4.5, totalRatings: 25 }, 'attraction', true), true);
    assert.equal(meetsQualityFloor({ rating: 4.1, totalRatings: 900 }, 'restaurant'), false);
});

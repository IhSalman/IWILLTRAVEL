/** Destination parsing (Places / Geocoding shapes), kind detection and ambiguity detection. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    candidateFromSuggestion,
    classifyDestination,
    destinationFromGeocodeResult,
    destinationFromPlace,
    detectAmbiguity,
    foldText,
} from './destination';

// Shapes follow the documented Places API (New) and Geocoding API responses.
const placeValenciaES = {
    id: 'ChIJb7Dv8ExPYA0ROR1_HwFRo7Q',
    displayName: { text: 'Valencia', languageCode: 'en' },
    formattedAddress: 'Valencia, Spain',
    location: { latitude: 39.4699075, longitude: -0.3762881 },
    viewport: { low: { latitude: 39.2784496, longitude: -0.4325512 }, high: { latitude: 39.5666699, longitude: -0.2723496 } },
    types: ['locality', 'political'],
    addressComponents: [
        { longText: 'Valencia', shortText: 'Valencia', types: ['locality', 'political'] },
        { longText: 'Valencia', shortText: 'V', types: ['administrative_area_level_2', 'political'] },
        { longText: 'Valencian Community', shortText: 'Valencian Community', types: ['administrative_area_level_1', 'political'] },
        { longText: 'Spain', shortText: 'ES', types: ['country', 'political'] },
    ],
};

const geocodeJapan = {
    place_id: 'ChIJLxl_1w9OZzQRRFJmfNR1QvU',
    formatted_address: 'Japan',
    types: ['country', 'political'],
    address_components: [{ long_name: 'Japan', short_name: 'JP', types: ['country', 'political'] }],
    geometry: {
        location: { lat: 36.204824, lng: 138.252924 },
        viewport: { northeast: { lat: 45.6412626, lng: 154.0031455 }, southwest: { lat: 20.3585295, lng: 122.8554688 } },
    },
};

const geocodeSingapore = {
    place_id: 'ChIJdZOLiiMR2jERxPWrUs9peIg',
    formatted_address: 'Singapore',
    types: ['country', 'political'],
    address_components: [{ long_name: 'Singapore', short_name: 'SG', types: ['country', 'political'] }],
    geometry: {
        location: { lat: 1.352083, lng: 103.819836 },
        viewport: { northeast: { lat: 1.4784001, lng: 104.0945001 }, southwest: { lat: 1.1496, lng: 103.594 } },
    },
};

const suggestion = (placeId: string, main: string, secondary: string) => ({
    placePrediction: {
        placeId,
        text: { text: `${main}, ${secondary}` },
        structuredFormat: { mainText: { text: main }, secondaryText: { text: secondary } },
        types: ['locality', 'political'],
    },
});

test('destination: Places (New) city becomes a city fence in Spain', () => {
    const d = destinationFromPlace(placeValenciaES)!;
    assert.equal(d.kind, 'city');
    assert.equal(d.countryCode, 'ES');
    assert.equal(d.name, 'Valencia');
    assert.equal(d.label, 'Valencia, Spain');
    assert.equal(d.region, 'Valencian Community');
    assert.ok(d.radiusKm >= 8 && d.radiusKm <= 35, `radius ${d.radiusKm}`);
});

test('destination: a country is a country, a city-state is planned like a city', () => {
    const japan = destinationFromGeocodeResult(geocodeJapan)!;
    assert.equal(japan.kind, 'country');
    assert.equal(japan.countryCode, 'JP');
    const sg = destinationFromGeocodeResult(geocodeSingapore)!;
    assert.equal(sg.kind, 'city');
    assert.equal(sg.countryCode, 'SG');
});

test('destination: a large province without city types is a region', () => {
    const bali = { low: { lat: -8.85, lng: 114.43 }, high: { lat: -8.06, lng: 115.71 } };
    assert.equal(classifyDestination(['administrative_area_level_1', 'political'], bali), 'region');
});

test('destination: results without a country are refused', () => {
    assert.equal(destinationFromPlace({ ...placeValenciaES, addressComponents: [] }), null);
});

test('ambiguity: bare "Valencia" with Spain and Venezuela suggestions is ambiguous', () => {
    const cands = [
        suggestion('es', 'Valencia', 'Spain'),
        suggestion('ve', 'Valencia', 'Carabobo, Venezuela'),
        suggestion('x', 'Valencia Street', 'San Francisco, CA, USA'),
    ].map(candidateFromSuggestion).filter((c) => c !== null);
    const amb = detectAmbiguity('Valencia', cands)!;
    assert.ok(amb);
    assert.deepEqual(amb.map((c) => c.placeId), ['es', 've']);
});

test('ambiguity: two Portlands in the same country are still ambiguous', () => {
    const cands = [suggestion('or', 'Portland', 'OR, USA'), suggestion('me', 'Portland', 'ME, USA')]
        .map(candidateFromSuggestion)
        .filter((c) => c !== null);
    assert.ok(detectAmbiguity('portland', cands));
});

test('ambiguity: a qualified or unique name is not ambiguous', () => {
    const cands = [suggestion('es', 'Valencia', 'Spain'), suggestion('ve', 'Valencia', 'Carabobo, Venezuela')]
        .map(candidateFromSuggestion)
        .filter((c) => c !== null);
    assert.equal(detectAmbiguity('Valencia, Spain', cands), null);
    const kyoto = [suggestion('k', 'Kyoto', 'Japan')].map(candidateFromSuggestion).filter((c) => c !== null);
    assert.equal(detectAmbiguity('Kyoto', kyoto), null);
});

test('foldText ignores accents and punctuation', () => {
    assert.equal(foldText('Córdoba'), 'cordoba');
    assert.equal(foldText('  San José! '), 'san jose');
});

/** Visit durations and cost labels come from data; Wikipedia matching needs proximity and a similar name. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costLabel, formatDuration, visitMinutesForTypes, DEFAULT_VISIT_MIN } from './visit-facts';
import { matchArticle, nameSimilarity } from '@/lib/enrichment/wikipedia';

test('durations by type, most specific first', () => {
    assert.equal(visitMinutesForTypes(['museum', 'tourist_attraction']), 120);
    assert.equal(visitMinutesForTypes(['Church', 'tourist_attraction']), 45);
    assert.equal(visitMinutesForTypes(['zoo']), 180);
    assert.equal(visitMinutesForTypes([]), DEFAULT_VISIT_MIN);
    assert.equal(formatDuration(120), '2 h');
    assert.equal(formatDuration(75), '1 h 15 min');
    assert.equal(formatDuration(40), '40 min');
});

test('cost labels never guess an unknown price', () => {
    assert.equal(costLabel('PRICE_LEVEL_FREE'), 'Free');
    assert.equal(costLabel('MODERATE'), '$$ · Moderate');
    assert.equal(costLabel(null), 'Check prices on site');
});

test('wikipedia: matching needs a similar name within 300 m', () => {
    const cathedral = { name: 'Valencia Cathedral', lat: 39.4755, lng: -0.3753 };
    const pages = [
        { title: 'Valencia Cathedral', description: 'Roman Catholic cathedral in Valencia, Spain', wikidataId: 'Q1', lat: 39.4756, lng: -0.3752 },
        { title: 'Plaça de la Reina', description: 'square', lat: 39.4750, lng: -0.3756 },
    ];
    const m = matchArticle(cathedral, pages)!;
    assert.equal(m.title, 'Valencia Cathedral');
    assert.equal(m.wikidataId, 'Q1');
    assert.ok(m.wikipediaUrl.endsWith('/Valencia_Cathedral'));
    // Same name 2 km away is not a match.
    assert.equal(matchArticle(cathedral, [{ ...pages[0], lat: 39.49, lng: -0.3753 }]), null);
    // Nearby but unrelated article is not a match.
    assert.equal(matchArticle(cathedral, [pages[1]]), null);
});

test('wikipedia: name similarity handles accents and word order', () => {
    assert.ok(nameSimilarity('Mercado de Colón', 'Mercado de Colon') > 0.9);
    assert.ok(nameSimilarity('Central Market of Valencia', 'Central Market, Valencia') >= 0.5);
    assert.ok(nameSimilarity('Museum', 'Museum of Fine Arts') < 0.5);
});

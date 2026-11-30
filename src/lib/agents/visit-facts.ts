/**
 * Facts the itinerary states as data, never as LLM output: how long a visit
 * takes (by place type) and what it costs (from Google's price level).
 * Pure functions, unit-tested in visit-facts.test.ts.
 */
import { normType } from '@/lib/geo/geo-gate';

/** Typical visit length in minutes by Google place type (first match wins, most specific first). */
const DURATIONS: Array<[string[], number]> = [
    [['amusement_park', 'theme_park', 'water_park', 'zoo', 'aquarium', 'wildlife_park'], 180],
    [['national_park', 'hiking_area', 'state_park', 'ski_resort', 'beach'], 150],
    [['museum', 'art_museum', 'history_museum', 'art_gallery', 'science_museum', 'castle', 'palace'], 120],
    [['market', 'farmers_market', 'flea_market', 'shopping_mall', 'food_court'], 75],
    [['botanical_garden', 'garden', 'park', 'city_park', 'plaza', 'cultural_center'], 60],
    [['historical_landmark', 'historical_place', 'monument', 'cultural_landmark', 'tourist_attraction', 'stadium'], 60],
    [['church', 'cathedral', 'mosque', 'synagogue', 'hindu_temple', 'buddhist_temple', 'shinto_shrine', 'place_of_worship'], 45],
    [['observation_deck', 'scenic_spot', 'viewpoint', 'bridge', 'fountain', 'town_square', 'sculpture'], 40],
    [['restaurant', 'cafe', 'coffee_shop', 'bakery', 'bar'], 75],
];

export const DEFAULT_VISIT_MIN = 75;

export function visitMinutesForTypes(types: (string | null | undefined)[]): number {
    const norm = types.filter((t): t is string => !!t).map(normType);
    for (const t of norm) {
        for (const [keys, min] of DURATIONS) if (keys.includes(t)) return min;
    }
    return DEFAULT_VISIT_MIN;
}

export function formatDuration(min: number): string {
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (!h) return `${m} min`;
    return m ? `${h} h ${m} min` : `${h} h`;
}

/** Google price level → a short label. Unknown prices are never guessed. */
export function costLabel(priceLevel: string | null | undefined): string {
    const p = String(priceLevel || '').toUpperCase().replace('PRICE_LEVEL_', '');
    switch (p) {
        case 'FREE':
            return 'Free';
        case 'INEXPENSIVE':
            return '$ · Inexpensive';
        case 'MODERATE':
            return '$$ · Moderate';
        case 'EXPENSIVE':
            return '$$$ · Expensive';
        case 'VERY_EXPENSIVE':
            return '$$$$ · Very expensive';
        default:
            return 'Check prices on site';
    }
}

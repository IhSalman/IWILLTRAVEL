/** Meals: next to the right stop, open at that time, within budget, matching the diet, never repeated. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { budgetFit, dietaryFit, isEatery, mealAnchors, openAt, pickMeal, type MealStop } from './meal-planner';
import { radiusForViewport, type GeoFence } from '@/lib/geo/geo-gate';
import type { RestaurantPlace } from '@/app/api/agent-itinerary/tools';

const vp = { low: { lat: 39.2784, lng: -0.4325 }, high: { lat: 39.5666, lng: -0.2723 } };
const center = { lat: 39.4699, lng: -0.3763 };
const FENCE: GeoFence = { countryCode: 'ES', center, viewport: vp, radiusKm: radiusForViewport(center, vp, 'city'), kind: 'city' };

const HOURS_LUNCH_DINNER = [
    'Monday: Closed',
    'Tuesday: 1:00 – 4:00 PM, 8:00 – 11:30 PM',
    'Wednesday: 1:00 – 4:00 PM, 8:00 – 11:30 PM',
    'Thursday: 1:00 – 4:00 PM, 8:00 – 11:30 PM',
    'Friday: 1:00 – 4:00 PM, 8:00 – 11:30 PM',
    'Saturday: 1:00 – 4:00 PM, 8:00 – 11:30 PM',
    'Sunday: 1:00 – 4:00 PM',
];

let n = 0;
function r(name: string, lat: number, lng: number, extra: Partial<RestaurantPlace> = {}): RestaurantPlace {
    n++;
    return {
        placeId: `r${n}`, name, address: `${name}, València`, lat, lng, rating: 4.6, totalRatings: 800, priceLevel: 'moderate',
        primaryType: 'restaurant', types: ['restaurant'], countryCode: 'ES', locality: 'València', area: '', businessStatus: 'OPERATIONAL',
        googleMapsUri: `https://maps.google.com/?cid=${n}`, source: 'google_places', openingHours: HOURS_LUNCH_DINNER,
        servesLunch: true, servesDinner: true, servesVegetarianFood: null, ...extra,
    };
}

const market: MealStop = { name: 'Mercado Central', lat: 39.4736, lng: -0.379, startMin: 600, endMin: 795 };
const cathedral: MealStop = { name: 'Valencia Cathedral', lat: 39.4755, lng: -0.3753, startMin: 840, endMin: 885 };

test('anchors: lunch after the stop that runs past noon, dinner after the last stop', () => {
    const a = mealAnchors([market, cathedral], 0);
    assert.equal(a.lunch!.stop.name, 'Mercado Central');
    assert.equal(a.lunch!.timeMin, 795);
    // A morning stop ending early still gets lunch no earlier than 11:45.
    assert.equal(mealAnchors([{ ...market, endMin: 660 }, cathedral], 0).lunch!.timeMin, 705);
    assert.equal(a.dinner!.stop.name, 'Valencia Cathedral');
    assert.equal(a.dinner!.timeMin, 19 * 60);
});

test('openAt reads Google weekday hours', () => {
    assert.equal(openAt(HOURS_LUNCH_DINNER, 'Tuesday', 13 * 60 + 15), true);
    assert.equal(openAt(HOURS_LUNCH_DINNER, 'Tuesday', 17 * 60), false);
    assert.equal(openAt(HOURS_LUNCH_DINNER, 'Monday', 13 * 60 + 15), false);
    assert.equal(openAt([], 'Tuesday', 800), null);
});

test('pick: nearby, open and good wins; far, closed, foreign and over-budget are excluded', () => {
    const used = new Set<string>();
    const near = r('Casa Near', 39.4740, -0.3785);
    const far = r('Far Away', 39.4900, -0.3500, { rating: 4.9, totalRatings: 9000 });
    const closedLunch = r('Dinner Only', 39.4738, -0.3788, { servesLunch: false });
    const pricey = r('Luxe', 39.4737, -0.3789, { priceLevel: 'very_expensive', rating: 4.9 });
    const foreign = r('Elsewhere', 39.4737, -0.3789, { countryCode: 'FR' });
    const pick = pickMeal({
        kind: 'lunch', candidates: [far, closedLunch, pricey, foreign, near],
        anchor: { stop: market, timeMin: 13 * 60 + 15 }, weekday: 'Tuesday', fence: FENCE, radiusM: 800, budget: 'moderate', used,
    })!;
    assert.equal(pick.name, 'Casa Near');
    assert.equal(pick.openAtMealTime, true);
    assert.equal(pick.anchorName, 'Mercado Central');
    assert.ok(pick.walkMinutes >= 1 && pick.walkMinutes <= 5);
    assert.ok(used.has(near.placeId));
    // Monday the place is closed → nothing to pick.
    const none = pickMeal({
        kind: 'lunch', candidates: [r('Mon Closed', 39.4740, -0.3785)],
        anchor: { stop: market, timeMin: 13 * 60 + 15 }, weekday: 'Monday', fence: FENCE, radiusM: 800, budget: 'moderate', used: new Set(),
    });
    assert.equal(none, null);
});

test('pick: a restaurant used on an earlier day is not repeated', () => {
    const a = r('Only One', 39.4740, -0.3785);
    const used = new Set([a.placeId]);
    assert.equal(
        pickMeal({ kind: 'dinner', candidates: [a], anchor: { stop: cathedral, timeMin: 20 * 60 + 30 }, weekday: 'Tuesday', fence: FENCE, radiusM: 800, budget: 'moderate', used }),
        null,
    );
});

test('diet and budget filters', () => {
    assert.equal(dietaryFit(r('Kebab House', 0, 0), 'halal'), null);
    assert.match(String(dietaryFit(r('Halal Kebab House', 0, 0), 'halal')), /confirm/);
    assert.equal(dietaryFit(r('Steak Co', 0, 0, { servesVegetarianFood: false }), 'vegetarian'), null);
    assert.ok(dietaryFit(r('Green Bowl', 0, 0, { servesVegetarianFood: true }), 'vegetarian'));
    assert.equal(dietaryFit(r('Any', 0, 0), 'none'), undefined);
    assert.equal(budgetFit('expensive', 'budget'), false);
    assert.equal(budgetFit('very_expensive', 'moderate'), false);
    assert.equal(budgetFit(null, 'budget'), true);
});

test('only real eateries: malls and hotels are not lunch spots', () => {
    assert.equal(isEatery({ primaryType: 'shopping_mall' }), false);
    assert.equal(isEatery({ primaryType: 'hotel' }), false);
    assert.equal(isEatery({ primaryType: 'spanish_restaurant' }), true);
    assert.equal(isEatery({ primaryType: 'cafe' }), true);
});

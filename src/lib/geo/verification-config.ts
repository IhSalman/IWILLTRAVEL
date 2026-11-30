/**
 * Every threshold the verified-itinerary pipeline uses, in one place.
 * Tune here, not inside agents. Pure constants, safe to import anywhere.
 */

export type DestinationKind = 'city' | 'region' | 'country';

/** Geographic fence around a destination. */
export const GEO_FENCE = {
    /** The destination's viewport is widened by this fraction on each side. */
    viewportBufferRatio: 0.15,
    /** A tiny town still gets this radius so sights just outside it count. */
    minRadiusKm: { city: 8, region: 25, country: 50 } as Record<DestinationKind, number>,
    /** Hard caps, so a huge viewport never lets in another part of the country. */
    maxRadiusKm: { city: 35, region: 400, country: 2500 } as Record<DestinationKind, number>,
};

/** Minimum quality for a place to be suggested at all. */
export const QUALITY_FLOORS = {
    attraction: { minRating: 4.0, minReviews: 50, adaptiveMinReviews: 20 },
    restaurant: { minRating: 4.2, minReviews: 100, adaptiveMinReviews: 30 },
} as const;

/** How far (metres) a meal may be from the stop it belongs to. */
export const MEAL_RADIUS_M: Record<'walking' | 'public' | 'rental', number> = {
    walking: 800,
    public: 1500,
    rental: 3000,
};

/**
 * Place types that are never sightseeing stops. A place with one of these as
 * its primary type is rejected unless Google also tags it as an attraction
 * (e.g. a historic train station).
 */
export const EXCLUDED_PRIMARY_TYPES = new Set([
    'lodging', 'hotel', 'motel', 'hostel', 'resort_hotel', 'bed_and_breakfast', 'guest_house',
    'extended_stay_hotel', 'inn', 'cottage', 'farmstay', 'private_guest_room', 'budget_japanese_inn',
    'japanese_inn', 'campground', 'camping_cabin', 'rv_park', 'mobile_home_park',
    'travel_agency', 'tour_agency', 'real_estate_agency', 'insurance_agency', 'car_rental', 'car_dealer',
    'gas_station', 'parking', 'atm', 'bank', 'lawyer', 'accounting', 'doctor', 'dentist', 'hospital',
    'pharmacy', 'drugstore', 'corporate_office', 'storage', 'moving_company', 'locksmith', 'plumber',
    'electrician', 'apartment_building', 'apartment_complex', 'condominium_complex', 'housing_complex',
    'school', 'primary_school', 'secondary_school', 'preschool', 'airport', 'bus_station', 'bus_stop',
    'subway_station', 'transit_station', 'taxi_stand', 'post_office', 'police', 'courthouse',
    'local_government_office', 'city_hall', 'embassy', 'consulate', 'gym', 'laundry', 'hair_salon',
    'beauty_salon', 'supermarket', 'grocery_store', 'convenience_store', 'hardware_store',
    'electronics_store', 'furniture_store', 'home_goods_store', 'cell_phone_store',
]);

/** Tags that override an excluded primary type (historic stations, landmark city halls). */
export const ATTRACTION_OVERRIDE_TYPES = new Set(['tourist_attraction', 'historical_landmark', 'historical_place', 'cultural_landmark']);

/** Types that make a place a restaurant/café rather than a sightseeing stop. */
export const FOOD_TYPES = new Set([
    'restaurant', 'cafe', 'coffee_shop', 'bakery', 'bar', 'pub', 'meal_takeaway', 'meal_delivery',
    'fast_food_restaurant', 'food_court', 'ice_cream_shop', 'dessert_shop', 'tea_house', 'wine_bar',
    'bistro', 'brasserie', 'diner', 'pizzeria', 'gastropub', 'deli', 'sandwich_shop', 'juice_shop',
    'donut_shop', 'bagel_shop', 'confectionery', 'chocolate_shop', 'cafeteria', 'snack_bar', 'cocktail_bar',
    'beer_garden', 'brewpub', 'tapas_bar', 'acai_shop', 'candy_store', 'food',
]);

/** A restaurant/café/bar type ("spanish_restaurant", "bistro", ...). */
export function isFoodType(type: string | null | undefined): boolean {
    const t = String(type || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    return !!t && (t.endsWith('_restaurant') || FOOD_TYPES.has(t));
}

/** International chains: used for meals only when nothing local fits. */
export const CHAIN_RE =
    /\b(hard rock cafe|mcdonald'?s|burger king|kfc|starbucks|subway|domino'?s|pizza hut|tgi friday'?s|five guys|vapiano|telepizza|taco bell|wendy'?s|dunkin'?|costa coffee|tim hortons|papa john'?s|nando'?s|wagamama|planet hollywood|rainforest cafe|carl'?s jr|popeyes|chipotle|leon|pret a manger)\b/i;

/** Itinerary cache lifetime: hours and closures change, so trips are rebuilt after this. */
export const ITINERARY_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Destination resolution cache lifetime (place IDs and boundaries change rarely). */
export const DESTINATION_CACHE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

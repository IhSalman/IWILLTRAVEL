/**
 * Agent 1: Discovery (grounding first, inside a geofence)
 *
 * Builds the "Truth Pool" of venues the planner may use. Every search is
 * restricted to the resolved destination's rectangle, and every result must
 * pass the Geo-Gate (right country, inside the area, operating, a visitable
 * type) and a quality floor before it can reach the planner. Rejections are
 * counted so evals can show what was filtered and why.
 *
 * Fallback: OpenStreetMap Nominatim, locked to the same country and viewbox.
 */

import { searchPlacesInArea, type AreaPlace, type AreaSearchParams } from '../tools';
import { DiscoveryResultSchema } from '../schemas';
import type { AgentInput, DiscoveryResult, PoolVenue } from '../types';
import type { ResolvedDestination } from '@/lib/geo/destination';
import { foldText } from '@/lib/geo/destination';
import { bayesianRating, checkPlace, meetsQualityFloor, normType, reasonCode } from '@/lib/geo/geo-gate';
import { isFoodType } from '@/lib/geo/verification-config';
import { wikiFactsFor } from '@/lib/enrichment/wikipedia';

/** Place types that suit each trip-form interest (matched by substring of the interest). */
const INTEREST_TYPES: Array<[RegExp, string[]]> = [
    [/art|gallery/i, ['art_gallery', 'art_museum', 'museum', 'cultural_center']],
    [/histor|heritage/i, ['historical_landmark', 'historical_place', 'monument', 'castle', 'palace', 'museum', 'history_museum']],
    [/cultur/i, ['museum', 'cultural_center', 'cultural_landmark', 'historical_landmark', 'performing_arts_theater', 'church', 'place_of_worship']],
    [/architect/i, ['historical_landmark', 'church', 'cathedral', 'palace', 'castle', 'bridge']],
    [/nature|outdoor|hik/i, ['park', 'national_park', 'botanical_garden', 'garden', 'hiking_area', 'beach', 'scenic_spot']],
    [/beach/i, ['beach']],
    [/photo|view/i, ['scenic_spot', 'observation_deck', 'viewpoint', 'bridge']],
    [/shop|market/i, ['market', 'shopping_mall', 'farmers_market', 'flea_market']],
    [/food|culinar|cuisine/i, ['market', 'food_court', 'farmers_market']],
    [/night|music/i, ['night_club', 'live_music_venue', 'concert_hall', 'performing_arts_theater']],
    [/family|kid|child/i, ['zoo', 'aquarium', 'amusement_park', 'park', 'science_museum']],
    [/adventure|sport/i, ['amusement_park', 'hiking_area', 'national_park', 'stadium']],
];

function matchesInterests(p: AreaPlace, interests: string[]): boolean {
    const types = new Set([p.primaryType, ...p.types].filter(Boolean).map((t) => normType(String(t))));
    return interests.some((i) => INTEREST_TYPES.some(([re, ts]) => re.test(i) && ts.some((t) => types.has(t))));
}

/** Pool size cap: more than this only bloats the planner prompt. */
const MAX_POOL = 60;


function discoveryQueries(dest: ResolvedDestination, interests: string[]): Omit<AreaSearchParams, 'rect' | 'regionCode'>[] {
    const n = dest.name;
    return [
        { textQuery: `top tourist attractions in ${n}`, includedType: 'tourist_attraction', pages: 2 },
        { textQuery: `must-see landmarks in ${n}`, pages: 1 },
        { textQuery: `museums in ${n}`, includedType: 'museum' },
        { textQuery: `historic sites and monuments in ${n}` },
        { textQuery: `parks gardens and viewpoints in ${n}` },
        { textQuery: `local markets in ${n}` },
        { textQuery: `hidden gems in ${n}` },
        // Food interests look for markets and food halls (restaurants are planned as meals).
        ...interests.slice(0, 3).map((i) => ({
            textQuery: /food|culinar|cuisine|eat|dining|gastr/i.test(i) ? `food markets and food halls in ${n}` : `best ${i} in ${n}`,
        })),
    ];
}

export function venueRank(v: { rating?: number; totalRatings?: number }): number {
    const count = v.totalRatings ?? 0;
    return bayesianRating(v.rating ?? 0, count) * Math.log10(10 + count);
}

async function nominatimFallback(dest: ResolvedDestination): Promise<AreaPlace[]> {
    // Nominatim allows ~1 request/second, so the few categories run in sequence.
    const categories = ['tourist attraction', 'museum', 'park'];
    const { low, high } = dest.viewport;
    const out: AreaPlace[] = [];
    for (const cat of categories) {
        try {
            const params = new URLSearchParams({
                q: `${cat} ${dest.name}`,
                format: 'jsonv2',
                limit: '8',
                addressdetails: '1',
                countrycodes: dest.countryCode.toLowerCase(),
                viewbox: `${low.lng},${high.lat},${high.lng},${low.lat}`,
                bounded: '1',
            });
            const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
                headers: { 'User-Agent': 'IWILLTRAVEL-itinerary/2.0' },
                signal: AbortSignal.timeout(4000),
            });
            if (res.ok) {
                for (const item of (await res.json()) || []) {
                    const name = item.name || item.display_name?.split(',')[0]?.trim();
                    const lat = parseFloat(item.lat);
                    const lng = parseFloat(item.lon);
                    if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;
                    out.push({
                        placeId: `osm_${item.osm_type || 'n'}${item.osm_id}`,
                        name,
                        address: item.display_name || '',
                        lat,
                        lng,
                        rating: 0, // OpenStreetMap has no ratings; never invent one
                        totalRatings: 0,
                        priceLevel: null,
                        primaryType: item.type || null,
                        types: [item.type, item.category].filter(Boolean),
                        countryCode: String(item.address?.country_code || '').toUpperCase(),
                        locality: item.address?.city || item.address?.town || item.address?.village || '',
                        area: item.address?.suburb || item.address?.neighbourhood || '',
                        businessStatus: null,
                        googleMapsUri: null,
                        source: 'osm',
                    });
                }
            }
        } catch {
            // one category timing out is fine
        }
        await new Promise((r) => setTimeout(r, 1100));
    }
    return out;
}

export async function discoveryAgent(input: AgentInput): Promise<DiscoveryResult> {
    const t = Date.now();
    const dest = input.resolvedDestination;
    if (!dest) {
        return {
            venues: [],
            source: 'none',
            error: 'destination_unresolved',
            timestamp: new Date().toISOString(),
            rejected: {},
        };
    }
    console.log(`[Agent 1: Discovery] Searching inside ${dest.label} (${dest.kind}, r=${dest.radiusKm} km)...`);

    const rejected: Record<string, number> = {};
    const reject = (reasons: string[]) => {
        for (const r of Array.from(new Set(reasons.map(reasonCode)))) rejected[r] = (rejected[r] || 0) + 1;
    };

    const isFood = (p: AreaPlace) => isFoodType(p.primaryType);

    let source = 'Google Places API (New), geofenced';
    let fallbackUsed = false;

    // 1. Geofenced searches
    const results = await Promise.all(
        discoveryQueries(dest, input.interests).map((q) =>
            searchPlacesInArea({ ...q, rect: dest.viewport, regionCode: dest.countryCode }).catch(() => [] as AreaPlace[]),
        ),
    );
    let raw: AreaPlace[] = results.flat();

    // 2. Fallback only when Google found almost nothing
    const gateOk = (p: AreaPlace) => checkPlace(p, dest).ok;
    if (raw.filter(gateOk).length < 4) {
        console.warn('[Agent 1: Discovery] Sparse Google results; trying OpenStreetMap inside the same area...');
        const osm = await nominatimFallback(dest);
        if (osm.length) {
            raw = raw.concat(osm);
            source = `${source} + OpenStreetMap`;
            fallbackUsed = true;
        }
    }

    // 3. Dedupe (place ID first, then same name), gate, and type filter
    const byId = new Map<string, AreaPlace>();
    for (const p of raw) if (p?.placeId && !byId.has(p.placeId)) byId.set(p.placeId, p);

    const passed: AreaPlace[] = [];
    for (const p of Array.from(byId.values())) {
        const gate = checkPlace(p, dest);
        if (!gate.ok) {
            reject(gate.reasons);
            continue;
        }
        // Restaurants, cafes and bars are never sightseeing stops: meals are planned separately
        // next to each day's stops. A food interest boosts markets and food halls instead.
        if (isFood(p)) {
            reject(['restaurant_not_a_sight']);
            continue;
        }
        passed.push(p);
    }

    // 4. Quality floor; small towns get a lower review-count floor (rating floor never drops)
    const needed = Math.max(12, input.days * 6);
    const isOsm = (p: AreaPlace) => p.source === 'osm';
    const standard = passed.filter((p) => isOsm(p) || meetsQualityFloor(p, 'attraction'));
    const adaptive = standard.length < needed;
    const quality = adaptive ? passed.filter((p) => isOsm(p) || meetsQualityFloor(p, 'attraction', true)) : standard;
    if (quality.length < passed.length) rejected.below_quality_floor = (rejected.below_quality_floor || 0) + passed.length - quality.length;

    // 5. One venue per name (the planner and UI address venues by name), best first
    const byName = new Map<string, AreaPlace>();
    for (const p of quality.sort((a, b) => venueRank(b) - venueRank(a))) {
        const key = foldText(p.name);
        if (!key) continue;
        if (byName.has(key)) {
            rejected.duplicate_name = (rejected.duplicate_name || 0) + 1;
            continue;
        }
        byName.set(key, p);
    }

    // 6. Free cross-check: a nearby Wikipedia article with the same name marks a notable
    //    landmark (ranking boost) and gives a sourced one-line description.
    const candidates = Array.from(byName.values()).slice(0, MAX_POOL);
    const wiki = await wikiFactsFor(candidates.slice(0, 45), { budgetMs: 6000 });

    const rank = (p: AreaPlace) =>
        venueRank(p) * (wiki.has(p.placeId) ? 1.15 : 1) * (matchesInterests(p, input.interests) ? 1.1 : 1);

    const checkedAt = new Date().toISOString();
    const venues: PoolVenue[] = candidates
        .sort((a, b) => rank(b) - rank(a))
        .map((p, i) => {
            const fact = wiki.get(p.placeId);
            return {
                ...p,
                vid: `V${i + 1}`,
                score: Math.round(rank(p) * 100) / 100,
                ...(fact ? { wiki: fact } : {}),
                verification: {
                    status: 'verified' as const,
                    sources: [isOsm(p) ? 'openstreetmap' : 'google_places', ...(fact ? ['wikipedia'] : [])],
                    checks: checkPlace(p, dest).checks,
                    checkedAt,
                },
            };
        });

    const output: DiscoveryResult = {
        venues,
        source,
        fallbackUsed,
        timestamp: checkedAt,
        rejected,
        qualityFloor: adaptive ? 'adaptive' : 'standard',
    };

    const validated = DiscoveryResultSchema.safeParse(output);
    if (!validated.success) console.warn('[Agent 1: Discovery] Schema warning:', validated.error.issues);

    const rejectedTotal = Object.values(rejected).reduce((s, n) => s + n, 0);
    console.log(
        `[Agent 1: Discovery] ${venues.length} verified venues (${wiki.size} with Wikipedia) in ${dest.label} via ${source} in ${Date.now() - t}ms; ${rejectedTotal} rejected`,
        rejected,
    );
    return output;
}

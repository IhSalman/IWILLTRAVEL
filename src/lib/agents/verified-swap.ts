/**
 * Verified replacements for live edits (Trip Co-Pilot, Disruption Sentinel).
 *
 * A replacement must come from a search limited to the day's own area, pass
 * the Geo-Gate against the trip's destination, have Google details by place
 * ID, and not be closed that weekday. Nothing is invented: unknown ratings
 * stay 0, and "open" is only claimed when hours were actually checked.
 */
import { googlePlaceDetails, searchPlacesInArea } from '@/app/api/agent-itinerary/tools';
import { centroidOf, haversineKm, type LatLng } from './geo-cluster';
import { getVenueHoursForWeekday } from './temporal-scheduler';
import { checkPlace, type GeoFence, type Viewport } from '@/lib/geo/geo-gate';
import { costLabel, formatDuration, visitMinutesForTypes } from './visit-facts';

export type TripFence = GeoFence & { label: string };

/** The trip's destination fence (trips made before verification have none). */
export function fenceFromItinerary(itin: any): TripFence | null {
    const d = itin?.blackboardState?.destination;
    if (!d?.countryCode || !d?.center || !d?.viewport || !d?.radiusKm) return null;
    return { countryCode: d.countryCode, center: d.center, viewport: d.viewport, radiusKm: d.radiusKm, kind: d.kind || 'city', label: d.label || d.name || '' };
}

function boxAround(c: LatLng, km: number): Viewport {
    const dLat = km / 111;
    const dLng = km / (111 * Math.max(0.2, Math.cos((c.lat * Math.PI) / 180)));
    return { low: { lat: c.lat - dLat, lng: c.lng - dLng }, high: { lat: c.lat + dLat, lng: c.lng + dLng } };
}

export interface VerifiedCandidate {
    detail: any;
    candidate: any;
}

/**
 * Find a verified place for a day: searches `query` inside a box around the
 * day's stops, plus the trip's own verified pool, nearest first.
 */
export async function findVerifiedReplacement(params: {
    itin: any;
    dayIdx: number;
    weekday: string;
    query: string;
    usedNames: Set<string>;
    maxKm?: number;
    accept?: (candidate: any) => boolean;
}): Promise<VerifiedCandidate | null> {
    const { itin, dayIdx, weekday, query, usedNames, accept } = params;
    const fence = fenceFromItinerary(itin);
    const maxKm = params.maxKm ?? 6;
    const day = itin.days?.[dayIdx] || {};
    const stops = (day.activities || []).filter((a: any) => typeof a?.lat === 'number' && typeof a?.lng === 'number');
    const centre = centroidOf(stops) ?? fence?.center ?? null;
    if (!centre) return null; // nothing to anchor a search to

    const searched = await searchPlacesInArea({ textQuery: query, rect: boxAround(centre, maxKm), regionCode: fence?.countryCode, pageSize: 10 }).catch(() => []);
    const pool: any[] = itin.blackboardState?.truthPool || [];
    const candidates = [...searched, ...pool]
        .filter((c) => c?.name && c?.placeId && !usedNames.has(String(c.name).toLowerCase()))
        .filter((c) => typeof c.lat === 'number' && haversineKm(centre, c) <= maxKm)
        .filter((c) => !fence || checkPlace({ ...c, countryCode: c.countryCode || fence.countryCode }, fence).ok)
        .filter((c) => !accept || accept(c))
        .sort((a, b) => haversineKm(centre, a) - haversineKm(centre, b));

    for (const cand of candidates.slice(0, 6)) {
        const detail = await googlePlaceDetails(cand.name, fence?.label || '', cand.placeId, fence?.viewport).catch(() => null);
        if (!detail?.placeId) continue;
        if (fence && !checkPlace({ lat: detail.lat, lng: detail.lng, countryCode: detail.countryCode, businessStatus: detail.businessStatus, primaryType: detail.primaryType }, fence).ok) continue;
        if (getVenueHoursForWeekday(detail.openingHours, weekday)?.isClosed) continue;
        return { detail, candidate: cand };
    }
    return null;
}

/** Activity object for a verified replacement, with only real data. */
export function verifiedActivity(found: VerifiedCandidate, opts: { time: string; weekday: string; note: string; fence: TripFence | null }) {
    const { detail, candidate } = found;
    const hours = getVenueHoursForWeekday(detail.openingHours, opts.weekday);
    const hoursKnown = !!hours && !hours.isClosed;
    const minutes = visitMinutesForTypes([detail.primaryType, ...(detail.types || []), ...(candidate.types || [])]);
    const gate = opts.fence
        ? checkPlace({ lat: detail.lat, lng: detail.lng, countryCode: detail.countryCode, businessStatus: detail.businessStatus, primaryType: detail.primaryType }, opts.fence)
        : null;
    return {
        time: opts.time,
        title: detail.name || candidate.name,
        placeId: detail.placeId,
        googleMapsUri: detail.googleMapsUri || null,
        verification: {
            status: gate === null || gate.ok ? 'verified' : 'needs_check',
            sources: ['google_places'],
            checks: [...(gate?.checks || []), 'details_by_place_id', ...(hoursKnown ? ['open_at_time'] : [])],
            checkedAt: new Date().toISOString(),
        },
        description: detail.summary || '',
        highlights: [],
        photoUrl: detail.photoUrl || null,
        editorialSummary: detail.summary || '',
        duration: formatDuration(minutes),
        cost: costLabel(detail.priceLevel),
        tip: hoursKnown ? `Open on ${opts.weekday}: ${hours!.raw.split(':').slice(1).join(':').trim()}` : 'Check opening hours before you go.',
        category: String(detail.primaryType || '').replace(/_/g, ' '),
        rating: detail.rating || 0,
        totalRatings: detail.totalRatings || 0,
        address: detail.address || candidate.address || '',
        openingHours: detail.openingHours || [],
        openingHoursVerified: hoursKnown,
        scheduleAdjustmentNote: opts.note,
        source: 'Google Maps',
        transportNote: '',
        bookingUrl: detail.googleMapsUri || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(detail.name)}&query_place_id=${detail.placeId}`,
        lat: detail.lat,
        lng: detail.lng,
        airQuality: detail.airQuality || null,
    };
}

/** Travel mode for the trip, from the itinerary's stored route or the saved transport choice. */
export function tripTravelMode(itin: any, transport?: string | null): 'WALK' | 'DRIVE' | 'TRANSIT' {
    const stored = itin?.days?.find((d: any) => d?.route?.mode)?.route?.mode;
    if (stored === 'WALK' || stored === 'DRIVE' || stored === 'TRANSIT') return stored;
    if (transport === 'public') return 'TRANSIT';
    if (transport === 'rental') return 'DRIVE';
    return 'WALK';
}

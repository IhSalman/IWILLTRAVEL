/**
 * Geo-Gate: proves a place belongs to the destination before a traveller sees it.
 *
 * A place passes only when it has coordinates, is in the destination's country,
 * sits inside the destination's (buffered) viewport and radius, is still
 * operating, and is a kind of place people actually visit.
 *
 * Pure functions, no I/O — unit-tested in geo-gate.test.ts.
 */
import { haversineKm, type LatLng } from '@/lib/agents/geo-cluster';
import {
    ATTRACTION_OVERRIDE_TYPES,
    EXCLUDED_PRIMARY_TYPES,
    GEO_FENCE,
    QUALITY_FLOORS,
    type DestinationKind,
} from './verification-config';

export interface Viewport {
    low: LatLng; // south-west
    high: LatLng; // north-east
}

/** The parts of a resolved destination the gate needs. */
export interface GeoFence {
    countryCode: string; // ISO 3166-1 alpha-2, upper case
    center: LatLng;
    viewport: Viewport;
    radiusKm: number;
    kind: DestinationKind;
}

export interface GatePlace {
    lat?: number | null;
    lng?: number | null;
    countryCode?: string | null;
    businessStatus?: string | null;
    primaryType?: string | null;
    types?: string[] | null;
}

export type GateCheck = 'has_coordinates' | 'in_country' | 'in_area' | 'operational' | 'visitable_type';

export interface GateResult {
    ok: boolean;
    /** Checks that passed. */
    checks: GateCheck[];
    /** Machine-readable reasons for failure, e.g. "wrong_country:VE". */
    reasons: string[];
    distanceKm: number | null;
}

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

export function hasCoordinates(p: { lat?: number | null; lng?: number | null }): p is LatLng {
    return isNum(p.lat) && isNum(p.lng) && !(p.lat === 0 && p.lng === 0);
}

/** Normalise a Google type string ("Tourist attraction" / "tourist_attraction") to snake_case. */
export const normType = (t: string) => t.trim().toLowerCase().replace(/[\s-]+/g, '_');

/** True when the longitude range wraps the antimeridian (e.g. Fiji). */
const wraps = (v: Viewport) => v.low.lng > v.high.lng;

/** Widen a viewport by `ratio` of its size on each side. */
export function bufferViewport(v: Viewport, ratio: number): Viewport {
    const latSpan = v.high.lat - v.low.lat;
    const lngSpan = wraps(v) ? v.high.lng + 360 - v.low.lng : v.high.lng - v.low.lng;
    const dLat = latSpan * ratio;
    const dLng = lngSpan * ratio;
    const wrapLng = (x: number) => (x > 180 ? x - 360 : x < -180 ? x + 360 : x);
    return {
        low: { lat: Math.max(-90, v.low.lat - dLat), lng: wrapLng(v.low.lng - dLng) },
        high: { lat: Math.min(90, v.high.lat + dLat), lng: wrapLng(v.high.lng + dLng) },
    };
}

export function inViewport(p: LatLng, v: Viewport): boolean {
    if (p.lat < v.low.lat || p.lat > v.high.lat) return false;
    return wraps(v) ? p.lng >= v.low.lng || p.lng <= v.high.lng : p.lng >= v.low.lng && p.lng <= v.high.lng;
}

/** Radius that covers the viewport, clamped by destination kind. */
export function radiusForViewport(center: LatLng, v: Viewport, kind: DestinationKind): number {
    const corners: LatLng[] = [v.low, v.high, { lat: v.low.lat, lng: v.high.lng }, { lat: v.high.lat, lng: v.low.lng }];
    const half = Math.max(...corners.map((c) => haversineKm(center, c)));
    const withBuffer = half * (1 + GEO_FENCE.viewportBufferRatio);
    return Math.min(GEO_FENCE.maxRadiusKm[kind], Math.max(GEO_FENCE.minRadiusKm[kind], withBuffer));
}

/** The area a place must fall in: buffered viewport, but never smaller than the kind's minimum radius. */
function inFence(p: LatLng, fence: GeoFence): { ok: boolean; distanceKm: number } {
    const distanceKm = haversineKm(fence.center, p);
    if (distanceKm > fence.radiusKm) return { ok: false, distanceKm };
    // Inside the minimum radius always counts (tiny towns have tiny viewports).
    if (distanceKm <= GEO_FENCE.minRadiusKm[fence.kind]) return { ok: true, distanceKm };
    return { ok: inViewport(p, bufferViewport(fence.viewport, GEO_FENCE.viewportBufferRatio)), distanceKm };
}

export function isVisitableType(p: GatePlace): boolean {
    const types = (p.types || []).map(normType);
    const primary = p.primaryType ? normType(p.primaryType) : types[0];
    if (!primary || !EXCLUDED_PRIMARY_TYPES.has(primary)) return true;
    return types.some((t) => ATTRACTION_OVERRIDE_TYPES.has(t));
}

/** Run every gate check on a place. */
export function checkPlace(p: GatePlace, fence: GeoFence): GateResult {
    const checks: GateCheck[] = [];
    const reasons: string[] = [];
    let distanceKm: number | null = null;

    if (hasCoordinates(p)) {
        checks.push('has_coordinates');
        const area = inFence(p, fence);
        distanceKm = Math.round(area.distanceKm * 10) / 10;
        if (area.ok) checks.push('in_area');
        else reasons.push(`outside_area:${distanceKm}km`);
    } else {
        reasons.push('no_coordinates');
    }

    const cc = p.countryCode?.trim().toUpperCase();
    if (cc && cc === fence.countryCode.toUpperCase()) checks.push('in_country');
    else reasons.push(cc ? `wrong_country:${cc}` : 'country_unknown');

    // Landmarks and natural features often carry no business status at all.
    if (!p.businessStatus || p.businessStatus === 'OPERATIONAL') checks.push('operational');
    else reasons.push(`not_operational:${p.businessStatus}`);

    if (isVisitableType(p)) checks.push('visitable_type');
    else reasons.push(`excluded_type:${normType(p.primaryType || p.types?.[0] || '')}`);

    return { ok: reasons.length === 0, checks, reasons, distanceKm };
}

/** First reason code without its detail, for counting ("wrong_country", "outside_area"…). */
export const reasonCode = (reason: string) => reason.split(':')[0];

export interface QualityPlace {
    rating?: number | null;
    totalRatings?: number | null;
}

/**
 * Rating / review-count floor. `adaptive` lowers the review count for small
 * towns where few places have many reviews; the rating floor never drops.
 */
export function meetsQualityFloor(p: QualityPlace, kind: keyof typeof QUALITY_FLOORS, adaptive = false): boolean {
    const floor = QUALITY_FLOORS[kind];
    const rating = p.rating ?? 0;
    const reviews = p.totalRatings ?? 0;
    const minReviews = adaptive ? floor.adaptiveMinReviews : floor.minReviews;
    return rating >= floor.minRating && reviews >= minReviews;
}

/** Bayesian-weighted rating: few reviews pull a score towards the prior. */
export function bayesianRating(rating: number, count: number, prior = 4.2, weight = 50): number {
    if (!count) return prior * 0.9;
    return (count / (count + weight)) * rating + (weight / (count + weight)) * prior;
}

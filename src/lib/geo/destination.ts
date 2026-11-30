/**
 * Destination model: turns a Google place (Places API New or Geocoding result)
 * into a ResolvedDestination with a geographic fence, and detects ambiguous
 * free-text destinations ("Valencia": Spain or Venezuela?).
 *
 * Pure functions, no I/O — the network side lives in destination-api.ts.
 */
import { haversineKm, type LatLng } from '@/lib/agents/geo-cluster';
import { radiusForViewport, type GeoFence, type Viewport } from './geo-gate';
import type { DestinationKind } from './verification-config';

export interface ResolvedDestination extends GeoFence {
    placeId: string;
    /** Short name used in prompts and titles, e.g. "Valencia". */
    name: string;
    /** Full label shown to the traveller, e.g. "Valencia, Spain". */
    label: string;
    country: string;
    region?: string;
    types: string[];
}

export interface DestinationCandidate {
    placeId: string;
    label: string;
    mainText: string;
    secondaryText: string;
}

export type ResolveOutcome =
    | { status: 'resolved'; destination: ResolvedDestination }
    | { status: 'ambiguous'; query: string; candidates: DestinationCandidate[] }
    | { status: 'not_found'; query: string };

/** Address component in either Geocoding (long_name) or Places New (longText) shape. */
export interface AnyAddressComponent {
    long_name?: string;
    short_name?: string;
    longText?: string;
    shortText?: string;
    types?: string[];
}

export function componentOf(components: AnyAddressComponent[] | undefined, type: string, form: 'long' | 'short' = 'long'): string {
    const c = (components || []).find((x) => x.types?.includes(type));
    if (!c) return '';
    return (form === 'short' ? c.short_name ?? c.shortText : c.long_name ?? c.longText) || '';
}

/** ISO country code (upper case) from address components, or ''. */
export const countryCodeOf = (components: AnyAddressComponent[] | undefined) =>
    componentOf(components, 'country', 'short').toUpperCase();

/** Neighbourhood-level area name for a place, used to label a day's area. */
export function areaNameOf(components: AnyAddressComponent[] | undefined): string {
    const name =
        componentOf(components, 'neighborhood') ||
        componentOf(components, 'sublocality_level_1') ||
        componentOf(components, 'sublocality') ||
        '';
    // Long administrative names ("União das freguesias de …") are not useful area labels.
    return name.length <= 40 ? name : '';
}

/** City/town name for a place. */
export function localityOf(components: AnyAddressComponent[] | undefined): string {
    return (
        componentOf(components, 'locality') ||
        componentOf(components, 'postal_town') ||
        componentOf(components, 'administrative_area_level_2') ||
        ''
    );
}

const CITY_TYPES = new Set([
    'locality', 'postal_town', 'sublocality', 'sublocality_level_1', 'neighborhood', 'administrative_area_level_3',
]);
/** City-states, small islands and compact prefectures are planned like a city. */
const CITY_LIKE_MAX_HALF_KM = 60;

export function halfDiagonalKm(v: Viewport): number {
    return haversineKm(v.low, v.high) / 2;
}

export function classifyDestination(types: string[], viewport: Viewport): DestinationKind {
    if (types.some((t) => CITY_TYPES.has(t))) return 'city';
    if (halfDiagonalKm(viewport) <= CITY_LIKE_MAX_HALF_KM) return 'city';
    if (types.includes('country')) return 'country';
    return 'region';
}

/** Fallback viewport when Google returns none: a square around the centre. */
function squareAround(c: LatLng, km: number): Viewport {
    const dLat = km / 111;
    const dLng = km / (111 * Math.max(0.2, Math.cos((c.lat * Math.PI) / 180)));
    return { low: { lat: c.lat - dLat, lng: c.lng - dLng }, high: { lat: c.lat + dLat, lng: c.lng + dLng } };
}

function build(params: {
    placeId: string;
    displayName?: string;
    label: string;
    center: LatLng;
    viewport: Viewport | null;
    components: AnyAddressComponent[];
    types: string[];
}): ResolvedDestination | null {
    const countryCode = countryCodeOf(params.components);
    if (!params.placeId || !countryCode) return null;
    const viewport = params.viewport ?? squareAround(params.center, 10);
    const kind = classifyDestination(params.types, viewport);
    const country = componentOf(params.components, 'country');
    const region = componentOf(params.components, 'administrative_area_level_1') || undefined;
    const name =
        (kind === 'city' ? localityOf(params.components) : '') ||
        params.displayName ||
        params.label.split(',')[0].trim();
    return {
        placeId: params.placeId,
        name,
        label: params.label || [name, country].filter(Boolean).join(', '),
        kind,
        countryCode,
        country,
        region,
        center: params.center,
        viewport,
        radiusKm: Math.round(radiusForViewport(params.center, viewport, kind) * 10) / 10,
        types: params.types,
    };
}

/** From a Places API (New) place: fields id, displayName, formattedAddress, location, viewport, addressComponents, types. */
export function destinationFromPlace(p: any): ResolvedDestination | null {
    if (!p?.id || !p?.location) return null;
    const center = { lat: p.location.latitude, lng: p.location.longitude };
    const viewport = p.viewport?.low && p.viewport?.high
        ? {
              low: { lat: p.viewport.low.latitude, lng: p.viewport.low.longitude },
              high: { lat: p.viewport.high.latitude, lng: p.viewport.high.longitude },
          }
        : null;
    return build({
        placeId: p.id,
        displayName: p.displayName?.text,
        label: p.formattedAddress || p.displayName?.text || '',
        center,
        viewport,
        components: p.addressComponents || [],
        types: p.types || [],
    });
}

/** From a Geocoding API result. */
export function destinationFromGeocodeResult(r: any): ResolvedDestination | null {
    const loc = r?.geometry?.location;
    if (!r?.place_id || !loc) return null;
    const vp = r.geometry.viewport || r.geometry.bounds;
    const viewport = vp?.southwest && vp?.northeast
        ? { low: { lat: vp.southwest.lat, lng: vp.southwest.lng }, high: { lat: vp.northeast.lat, lng: vp.northeast.lng } }
        : null;
    return build({
        placeId: r.place_id,
        label: r.formatted_address || '',
        center: { lat: loc.lat, lng: loc.lng },
        viewport,
        components: r.address_components || [],
        types: r.types || [],
    });
}

/** Lower-case, accent-free, single-spaced, for name comparison. */
export function foldText(s: string): string {
    return s
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^0-9a-zÀ-῿Ⰰ-￿]+/g, ' ')
        .trim();
}

/** Places Autocomplete (New) suggestion → candidate. */
export function candidateFromSuggestion(s: any): DestinationCandidate | null {
    const p = s?.placePrediction;
    if (!p?.placeId) return null;
    const mainText = p.structuredFormat?.mainText?.text || p.text?.text?.split(',')[0] || '';
    const secondaryText = p.structuredFormat?.secondaryText?.text || '';
    return {
        placeId: p.placeId,
        label: p.text?.text || [mainText, secondaryText].filter(Boolean).join(', '),
        mainText,
        secondaryText,
    };
}

/**
 * A bare name is ambiguous when several suggestions share exactly that name but
 * sit in different places ("Valencia" → Spain / Venezuela; "Portland" → Oregon /
 * Maine). A query with a qualifier ("Valencia, Spain") is never ambiguous.
 */
export function detectAmbiguity(query: string, candidates: DestinationCandidate[]): DestinationCandidate[] | null {
    if (/[,]/.test(query)) return null;
    const q = foldText(query);
    if (!q) return null;
    const same = candidates.filter((c) => foldText(c.mainText) === q);
    const places = new Set(same.map((c) => foldText(c.secondaryText)));
    return places.size >= 2 ? same.slice(0, 5) : null;
}

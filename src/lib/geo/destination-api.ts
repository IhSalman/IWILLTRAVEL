/**
 * Network side of destination resolution (Agent 0).
 *
 * - `autocompleteDestinations`: Places Autocomplete (New), regions only, for the trip form.
 * - `resolveDestinationById`: Places Details (New) for a picked suggestion. Cached 90 days.
 * - `resolveDestinationText`: free text (URL param, Telegram, guides). With
 *   `interactive`, an ambiguous name returns candidates instead of guessing.
 *
 * Every Google call goes through trackedFetch so it shows on /admin/usage.
 */
import { cached } from '@/utils/cache';
import { trackedFetch } from '@/lib/usage/api-usage';
import {
    candidateFromSuggestion,
    destinationFromGeocodeResult,
    destinationFromPlace,
    detectAmbiguity,
    foldText,
    type DestinationCandidate,
    type ResolveOutcome,
    type ResolvedDestination,
} from './destination';
import { DESTINATION_CACHE_TTL_MS } from './verification-config';

const KEY = () => process.env.GOOGLE_PLACES_API_KEY || '';

const DETAIL_FIELDS = 'id,displayName,formattedAddress,location,viewport,addressComponents,types';

export async function autocompleteDestinations(input: string, sessionToken?: string): Promise<DestinationCandidate[]> {
    const text = input.trim().slice(0, 120);
    if (!KEY() || text.length < 2) return [];
    try {
        const res = await trackedFetch('https://places.googleapis.com/v1/places:autocomplete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': KEY() },
            body: JSON.stringify({
                input: text,
                includedPrimaryTypes: ['(regions)'],
                languageCode: 'en',
                ...(sessionToken ? { sessionToken } : {}),
            }),
        });
        if (!res.ok) {
            console.warn('[Destination] autocomplete failed:', res.status);
            return [];
        }
        const data = await res.json();
        return (data.suggestions || []).map(candidateFromSuggestion).filter((c: DestinationCandidate | null): c is DestinationCandidate => !!c);
    } catch (err: any) {
        console.warn('[Destination] autocomplete error:', err.message);
        return [];
    }
}

async function fetchPlaceDestination(placeId: string, sessionToken?: string): Promise<ResolvedDestination | null> {
    try {
        const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?languageCode=en${
            sessionToken ? `&sessionToken=${encodeURIComponent(sessionToken)}` : ''
        }`;
        const res = await trackedFetch(url, { headers: { 'X-Goog-Api-Key': KEY(), 'X-Goog-FieldMask': DETAIL_FIELDS } });
        if (!res.ok) {
            console.warn('[Destination] details failed:', res.status);
            return null;
        }
        return destinationFromPlace(await res.json());
    } catch (err: any) {
        console.warn('[Destination] details error:', err.message);
        return null;
    }
}

/** Resolve a place ID picked from autocomplete. */
export async function resolveDestinationById(placeId: string, sessionToken?: string): Promise<ResolvedDestination | null> {
    if (!KEY() || !/^[\w-]{10,300}$/.test(placeId)) return null;
    return cached(`dest:v1:id:${placeId}`, DESTINATION_CACHE_TTL_MS, () => fetchPlaceDestination(placeId, sessionToken), {
        provider: 'google',
        endpoint: 'places.details.pro',
    });
}

async function geocodeDestination(text: string): Promise<ResolvedDestination | null> {
    try {
        const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(text)}&language=en&key=${KEY()}`;
        const res = await trackedFetch(url);
        const data = await res.json();
        if (data.status !== 'OK' || !data.results?.length) return null;
        return destinationFromGeocodeResult(data.results[0]);
    } catch (err: any) {
        console.warn('[Destination] geocode error:', err.message);
        return null;
    }
}

/**
 * Resolve free text. Non-interactive callers (Telegram, guides, evals) get the
 * most prominent match; interactive callers (the trip form) get candidates
 * when the name is ambiguous so the traveller chooses.
 */
export async function resolveDestinationText(text: string, opts: { interactive?: boolean } = {}): Promise<ResolveOutcome> {
    const query = text.trim();
    if (!KEY() || query.length < 2) return { status: 'not_found', query };

    const suggestions = await autocompleteDestinations(query);
    if (opts.interactive) {
        const amb = detectAmbiguity(query, suggestions);
        if (amb) return { status: 'ambiguous', query, candidates: amb };
    }

    const key = `dest:v1:t:${foldText(query)}`;
    const destination = await cached(
        key,
        DESTINATION_CACHE_TTL_MS,
        async () => (suggestions[0] ? await resolveDestinationById(suggestions[0].placeId) : null) ?? (await geocodeDestination(query)),
        { provider: 'google', endpoint: 'geocode' },
    );
    return destination ? { status: 'resolved', destination } : { status: 'not_found', query };
}

/** Resolve whatever the request carries: a picked place ID wins over free text. */
export async function resolveTripDestination(params: {
    destination: string;
    destinationPlaceId?: string;
    interactive?: boolean;
}): Promise<ResolveOutcome> {
    if (params.destinationPlaceId) {
        const d = await resolveDestinationById(params.destinationPlaceId);
        if (d) return { status: 'resolved', destination: d };
    }
    return resolveDestinationText(params.destination, { interactive: params.interactive });
}

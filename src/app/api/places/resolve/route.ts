/**
 * Resolves a picked autocomplete suggestion to an exact destination
 * (and closes the autocomplete billing session). Returns only what the
 * trip form needs to show: label, kind and country.
 */
import { NextResponse } from 'next/server';
import { resolveDestinationById } from '@/lib/geo/destination-api';
import { allowIp } from '@/lib/geo/rate-limit';

export async function GET(req: Request) {
    const url = new URL(req.url);
    const placeId = url.searchParams.get('placeId') || '';
    const session = url.searchParams.get('session') || undefined;
    if (!/^[\w-]{10,300}$/.test(placeId)) return NextResponse.json({ error: 'Invalid place' }, { status: 400 });
    if (!allowIp(req.headers, 'places-resolve', 30)) {
        return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    }
    const d = await resolveDestinationById(placeId, session && /^[\w-]{8,64}$/.test(session) ? session : undefined);
    if (!d) return NextResponse.json({ error: 'Place not found' }, { status: 404 });
    return NextResponse.json({
        placeId: d.placeId,
        name: d.name,
        label: d.label,
        kind: d.kind,
        countryCode: d.countryCode,
    });
}

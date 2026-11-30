/**
 * Destination autocomplete for the trip form (cities, regions, countries).
 * Server proxy so the Places key never reaches the browser. Rate-limited per IP.
 */
import { NextResponse } from 'next/server';
import { autocompleteDestinations } from '@/lib/geo/destination-api';
import { allowIp } from '@/lib/geo/rate-limit';

export async function GET(req: Request) {
    const url = new URL(req.url);
    const q = (url.searchParams.get('q') || '').trim();
    const session = url.searchParams.get('session') || undefined;
    if (q.length < 2) return NextResponse.json({ suggestions: [] });
    if (!allowIp(req.headers, 'places-autocomplete', 60)) {
        return NextResponse.json({ suggestions: [], error: 'Too many requests' }, { status: 429 });
    }
    const safeSession = session && /^[\w-]{8,64}$/.test(session) ? session : undefined;
    const suggestions = await autocompleteDestinations(q, safeSession);
    return NextResponse.json({ suggestions: suggestions.slice(0, 6) });
}

/**
 * POST /api/search  { type: 'flights' | 'hotels' | 'cars', ... }
 * Older generic search endpoint (signed-in users). Amadeus self-service closed in
 * July 2026, so flights and hotels now come from the shared search engine
 * (src/lib/travel-search) and return its FlightSearchResult / HotelSearchResult.
 */
import { NextResponse } from 'next/server';
import { requireAuth } from '@/utils/auth';
import { searchFlights } from '@/lib/travel-search/flights';
import { searchHotels } from '@/lib/travel-search/hotels';

const VALID_SEARCH_TYPES = new Set(['flights', 'hotels', 'cars']);
const YMD = /^\d{4}-\d{2}-\d{2}$/;

const addDay = (ymd: string) => new Date(Date.parse(`${ymd}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

export async function POST(req: Request) {
    const authResult = await requireAuth();
    if ('error' in authResult) return authResult.error;

    try {
        const body = await req.json();
        const { type, origin, destination, date, returnDate, checkOut, adults = 1, cityCode, currency = 'USD' } = body || {};

        if (!type || !VALID_SEARCH_TYPES.has(type)) {
            return NextResponse.json({ error: 'Invalid search type. Must be one of: flights, hotels, cars.' }, { status: 400 });
        }

        if (type === 'flights') {
            if (!origin || !destination || !YMD.test(String(date || ''))) {
                return NextResponse.json({ error: 'origin, destination, and date (YYYY-MM-DD) are required for flight search.' }, { status: 400 });
            }
            const result = await searchFlights({
                origin: String(origin),
                destination: String(destination),
                departDate: date,
                returnDate: YMD.test(String(returnDate || '')) ? returnDate : null,
                adults: Number(adults) || 1,
                currency: String(currency),
                surface: 'app',
            });
            return NextResponse.json(result);
        }

        if (type === 'hotels') {
            const place = cityCode || destination;
            if (!place || !YMD.test(String(date || ''))) {
                return NextResponse.json({ error: 'cityCode (or destination) and date (YYYY-MM-DD) are required for hotel search.' }, { status: 400 });
            }
            const result = await searchHotels({
                destination: String(place),
                checkIn: date,
                checkOut: YMD.test(String(checkOut || '')) && checkOut > date ? checkOut : addDay(date),
                adults: Number(adults) || 2,
                currency: String(currency),
                surface: 'app',
            });
            return NextResponse.json(result);
        }

        // Cars: no provider yet; labelled estimates.
        return NextResponse.json([
            { type: 'CAR_RENTAL', vehicle: 'Economy Car', price: '35', maxPassengers: 4, isEstimate: true },
            { type: 'CAR_RENTAL', vehicle: 'Compact Car', price: '50', maxPassengers: 5, isEstimate: true },
            { type: 'CAR_RENTAL', vehicle: 'SUV / Midsize', price: '75', maxPassengers: 7, isEstimate: true },
        ]);
    } catch (error) {
        console.error('[POST /api/search] Error:', error);
        return NextResponse.json({ error: 'Travel search failed. Please try again.' }, { status: 500 });
    }
}

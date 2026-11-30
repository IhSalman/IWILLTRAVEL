/**
 * POST /api/flights
 * Flight search for the web search page, the trip tabs and the Flutter app (`AppConfig.flightsEndpoint`).
 *
 * Response: the full FlightSearchResult (query, options, analysis, compare, meta)
 * plus the older `flights` / `count` / `liveInventory` fields the mobile app reads.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { searchFlights } from '@/lib/travel-search/flights';
import { flightOptionToLegacy } from '@/lib/travel-search/legacy';
import { generateSmartFlights } from '@/app/api/agent-itinerary/agents/agent3';
import { allowIp } from '@/lib/geo/rate-limit';

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

const FlightSearchSchema = z
    .object({
        origin: z.string().trim().min(2).max(80),
        destination: z.string().trim().min(2).max(80),
        departureDate: ymd,
        returnDate: ymd.optional().nullable(),
        adults: z.number().int().min(1).max(9).optional().default(1),
        budget: z.enum(['budget', 'moderate', 'luxury', 'custom']).optional().default('moderate'),
        currency: z.string().regex(/^[A-Za-z]{3}$/).optional().default('USD'),
        surface: z.enum(['flight-search', 'radar', 'trip-flights', 'app']).optional().default('app'),
    })
    .refine((v) => v.departureDate >= new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), {
        message: 'Departure date is in the past',
        path: ['departureDate'],
    })
    .refine((v) => !v.returnDate || v.returnDate >= v.departureDate, {
        message: 'Return date is before departure',
        path: ['returnDate'],
    });

export async function POST(req: Request) {
    if (!allowIp(req.headers, 'flight-search', 20)) {
        return NextResponse.json({ error: 'Too many searches. Please wait a minute.' }, { status: 429 });
    }
    try {
        const body = await req.json().catch(() => null);
        const parsed = FlightSearchSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: 'Invalid flight search', details: parsed.error.flatten() }, { status: 400 });
        }
        const q = parsed.data;
        const result = await searchFlights({
            origin: q.origin,
            destination: q.destination,
            departDate: q.departureDate,
            returnDate: q.returnDate || null,
            adults: q.adults,
            currency: q.currency,
            surface: q.surface,
        });

        const flights = result.options.length
            ? result.options.map(flightOptionToLegacy)
            : generateSmartFlights({
                  origin: q.origin,
                  destination: q.destination,
                  departureDate: q.departureDate,
                  returnDate: q.returnDate || undefined,
                  budget: q.budget,
              });

        return NextResponse.json({
            ...result,
            flights,
            count: flights.length,
            liveInventory: result.options.length > 0,
        });
    } catch (err: any) {
        console.error('[POST /api/flights] Error:', err);
        return NextResponse.json({ error: 'Flight search failed' }, { status: 500 });
    }
}

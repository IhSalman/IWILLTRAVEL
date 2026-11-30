/**
 * POST /api/travel-research
 * Flight & Stay Radar on the Travel Research page: one flight search and one
 * hotel search for a destination, from the shared search engine.
 */
import { NextResponse } from 'next/server';
import { requireAuth } from '@/utils/auth';
import { z } from 'zod';
import { searchFlights } from '@/lib/travel-search/flights';
import { searchHotels } from '@/lib/travel-search/hotels';
import type { FlightSearchResult, HotelSearchResult } from '@/lib/travel-search/types';

const RequestSchema = z.object({
    destination: z.string().trim().min(1).max(120),
    originCity: z.string().trim().max(80).optional(),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    nights: z.number().int().min(1).max(30).default(3),
    includeFlights: z.boolean().default(true),
    includeHotels: z.boolean().default(true),
    adults: z.number().int().min(1).max(9).default(1),
    currency: z.string().regex(/^[A-Za-z]{3}$/).default('USD'),
});

export const maxDuration = 60;

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export async function POST(req: Request) {
    const authResult = await requireAuth();
    if ('error' in authResult) return authResult.error;

    try {
        const parsed = RequestSchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) {
            return NextResponse.json({ error: 'invalid_request', details: parsed.error.issues }, { status: 400 });
        }
        const input = parsed.data;
        const checkOut = input.startDate ? addDays(input.startDate, input.nights) : null;

        const [flights, hotels] = await Promise.all([
            input.includeFlights && input.originCity && input.startDate
                ? searchFlights({
                      origin: input.originCity,
                      destination: input.destination,
                      departDate: input.startDate,
                      returnDate: checkOut,
                      adults: input.adults,
                      currency: input.currency,
                      surface: 'radar',
                  })
                : Promise.resolve(null),
            input.includeHotels && input.startDate && checkOut
                ? searchHotels({
                      destination: input.destination,
                      checkIn: input.startDate,
                      checkOut,
                      adults: Math.max(2, input.adults),
                      currency: input.currency,
                      surface: 'radar',
                  })
                : Promise.resolve(null),
        ]);

        const body: { flights: FlightSearchResult | null; hotels: HotelSearchResult | null } = { flights, hotels };
        return NextResponse.json(body);
    } catch (error: any) {
        console.error('[Travel Research API] Error:', error);
        return NextResponse.json({ error: 'An unexpected error occurred' }, { status: 500 });
    }
}

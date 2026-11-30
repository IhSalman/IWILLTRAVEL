/**
 * POST /api/hotels
 * Hotel search for the web search page, the trip tabs and the Flutter app (`AppConfig.hotelsEndpoint`).
 *
 * Response: the full HotelSearchResult (query, options, analysis, compare, meta)
 * plus the older `hotels` / `nights` / `count` / `liveInventory` fields the mobile app reads.
 * `cityCode` is kept for the app; `destination` (+ optional `placeId`) is preferred.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { searchHotels } from '@/lib/travel-search/hotels';
import { hotelOptionToLegacy } from '@/lib/travel-search/legacy';
import { generateSmartHotels } from '@/app/api/agent-itinerary/agents/agent3';
import { allowIp } from '@/lib/geo/rate-limit';

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

const HotelSearchSchema = z
    .object({
        destination: z.string().trim().min(2).max(120).optional(),
        cityCode: z.string().trim().min(2).max(120).optional(),
        placeId: z.string().regex(/^[\w-]{10,300}$/).optional().nullable(),
        checkIn: ymd,
        checkOut: ymd,
        adults: z.number().int().min(1).max(9).optional().default(2),
        budget: z.enum(['budget', 'moderate', 'luxury', 'custom']).optional().default('moderate'),
        currency: z.string().regex(/^[A-Za-z]{3}$/).optional().default('USD'),
        surface: z.enum(['hotel-search', 'radar', 'trip-hotels', 'app']).optional().default('app'),
    })
    .refine((v) => !!(v.destination || v.cityCode), { message: 'Destination is required', path: ['destination'] })
    .refine((v) => v.checkIn >= new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), {
        message: 'Check-in date is in the past',
        path: ['checkIn'],
    })
    .refine((v) => v.checkOut > v.checkIn, { message: 'Check-out must be after check-in', path: ['checkOut'] })
    .refine((v) => (Date.parse(v.checkOut) - Date.parse(v.checkIn)) / 86_400_000 <= 30, {
        message: 'Stays longer than 30 nights are not supported',
        path: ['checkOut'],
    });

export async function POST(req: Request) {
    if (!allowIp(req.headers, 'hotel-search', 20)) {
        return NextResponse.json({ error: 'Too many searches. Please wait a minute.' }, { status: 429 });
    }
    try {
        const body = await req.json().catch(() => null);
        const parsed = HotelSearchSchema.safeParse(body);
        if (!parsed.success) {
            return NextResponse.json({ error: 'Invalid hotel search', details: parsed.error.flatten() }, { status: 400 });
        }
        const q = parsed.data;
        const destination = (q.destination || q.cityCode)!;
        const result = await searchHotels({
            destination,
            placeId: q.placeId,
            checkIn: q.checkIn,
            checkOut: q.checkOut,
            adults: q.adults,
            currency: q.currency,
            surface: q.surface,
        });

        const city = result.query.destination;
        const hotels = result.options.length
            ? result.options.map((h) => hotelOptionToLegacy(h, city))
            : generateSmartHotels({ destination, checkIn: q.checkIn, checkOut: q.checkOut, nights: result.query.nights, budget: q.budget });

        return NextResponse.json({
            ...result,
            hotels,
            nights: result.query.nights,
            count: hotels.length,
            liveInventory: result.options.length > 0,
        });
    } catch (err: any) {
        console.error('[POST /api/hotels] Error:', err);
        return NextResponse.json({ error: 'Hotel search failed' }, { status: 500 });
    }
}

/**
 * Bridges search results into the itinerary's older Flight / Hotel shapes
 * (agent-itinerary/types.ts), which the pipeline, budget checks and saved trips use.
 * The full option rides along in `option`, so the trip tabs can show the new cards.
 */
import type { Flight, Hotel } from '@/app/api/agent-itinerary/types';
import { formatDuration } from './format';
import type { FlightOption, HotelOption } from './types';

export function flightOptionToLegacy(f: FlightOption): Flight {
    return {
        id: f.id,
        offerId: f.id,
        flightIata: f.flightNumbers[0],
        from: f.outbound.from,
        to: f.outbound.to,
        price: f.pricePerPerson,
        currency: f.currency,
        date: (f.outbound.departAt || '').slice(0, 10),
        departureTime: f.outbound.departAt || undefined,
        arrivalTime: f.outbound.arriveAt || undefined,
        airline: f.airlineNames.join(' + ') || f.airlines.join(' + ') || undefined,
        duration: formatDuration(f.outbound.durationMin) || undefined,
        stops: f.stops,
        source: f.isLive ? 'Live fare (Duffel)' : 'Recent price (Aviasales)',
        bookingUrl: f.book.goUrl,
        isEstimate: false,
        tier: f.tags.includes('cheapest') ? 'budget' : f.tags.includes('best') ? 'value' : undefined,
        option: f,
    };
}

export function hotelOptionToLegacy(h: HotelOption, city: string): Hotel {
    const tag = h.tags.includes('best-value') ? 'best-value' : h.tags.includes('cheapest') ? 'cheapest' : h.tags.includes('best-rated') ? 'best-rated' : undefined;
    return {
        id: h.id,
        offerId: h.id,
        city,
        name: h.name,
        price: h.pricePerNight,
        currency: h.currency,
        rating: h.reviewScore ?? undefined,
        stars: h.stars ?? undefined,
        source: 'Live rate (LiteAPI)',
        bookingUrl: h.book.goUrl,
        amenities: [h.refundable ? 'Free cancellation' : null, h.breakfast ? 'Breakfast available' : null].filter((a): a is string => !!a),
        isEstimate: false,
        roomType: h.roomName ?? undefined,
        tag,
        imageUrl: h.photo ?? undefined,
        location: h.address ?? undefined,
        option: h,
    };
}

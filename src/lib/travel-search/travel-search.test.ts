/** Tests for flight/hotel ranking, provider normalisers, partner links and /api/go signing. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeFlights, analyzeHotels, rankFlights, rankHotels } from './analyze';
import { agodaSearchUrl, aviasalesFromDataLink, aviasalesSearchUrl, bookingSearchUrl, brandForUrl } from './affiliate';
import { cheapestByDay, nearbyDays, tpTicketToFlight, windowMonths, type TpTicket } from './flights/travelpayouts';
import { duffelOfferToFlight, isoDurationToMin } from './flights/duffel';
import { dedupeFlights } from './flights';
import { liteHotelToRaw, summarizeRates } from './hotels/liteapi';
import { goLink, partnerLink, signGo, verifyGo } from './go-link';
import type { FlightOption, HotelOption, PartnerLink } from './types';

const BOOK: PartnerLink = { brand: 'aviasales', label: 'Aviasales', goUrl: '/api/go?x' };

function flight(id: string, price: number, durationMin: number, stops: number, departAt = '2026-12-15T09:00:00+02:00'): Omit<FlightOption, 'tags' | 'score'> {
    return {
        id,
        price,
        pricePerPerson: price,
        currency: 'USD',
        airlines: [id.toUpperCase().slice(0, 2)],
        airlineNames: [`Air ${id}`],
        flightNumbers: [`${id}1`],
        outbound: { from: 'HEL', to: 'BCN', departAt, arriveAt: null, durationMin, stops, via: [] },
        inbound: null,
        totalDurationMin: durationMin,
        stops,
        source: 'travelpayouts',
        isLive: false,
        book: BOOK,
    };
}

// ─── Flight ranking ─────────────────────────────────────────────────────────

test('flights: cheapest, fastest and best are tagged on the right options', () => {
    const ranked = rankFlights([
        flight('aa', 120, 600, 2), // cheapest, slow
        flight('bb', 180, 250, 0), // fast direct
        flight('cc', 140, 330, 1), // balanced
    ]);
    const tagOf = (tag: string) => ranked.find((f) => f.tags.includes(tag as any))?.id;
    assert.equal(tagOf('cheapest'), 'aa');
    assert.equal(tagOf('fastest'), 'bb');
    assert.equal(tagOf('best'), ranked[0].id, 'best is sorted first');
    assert.ok(ranked.find((f) => f.id === 'bb')!.tags.includes('direct'));
});

test('flights: a red-eye departure scores lower than the same flight in the morning', () => {
    const [a, b] = [flight('aa', 150, 300, 0, '2026-12-15T02:30:00+02:00'), flight('bb', 150, 300, 0, '2026-12-15T09:30:00+02:00')];
    const ranked = rankFlights([a, b]);
    assert.equal(ranked[0].id, 'bb');
});

test('flights: verdict mentions the cheaper nearby date and direct price', () => {
    const ranked = rankFlights([flight('aa', 120, 600, 2), flight('bb', 200, 250, 0)]);
    const a = analyzeFlights(ranked, {
        currency: 'USD',
        departDate: '2026-12-15',
        calendar: [
            { date: '2026-12-13', price: 90 },
            { date: '2026-12-15', price: 120 },
        ],
    });
    assert.equal(a.cheapestId, 'aa');
    assert.equal(a.directFrom, 200);
    assert.deepEqual(a.dateTip, { date: '2026-12-13', price: 90, saving: 30 });
    assert.ok(a.verdict.some((l) => l.includes('saves about $30')));
    assert.ok(a.verdict.some((l) => l.startsWith('Direct flights from $200')));
});

test('flights: price level compares with the month', () => {
    const ranked = rankFlights([flight('aa', 100, 300, 0)]);
    const month = Array.from({ length: 10 }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, price: 150 + i * 10 }));
    assert.equal(analyzeFlights(ranked, { currency: 'USD', monthDays: month }).priceLevel, 'low');
    const pricey = rankFlights([flight('aa', 500, 300, 0)]);
    assert.equal(analyzeFlights(pricey, { currency: 'USD', monthDays: month }).priceLevel, 'high');
});

test('flights: empty list gives an empty analysis', () => {
    const a = analyzeFlights([], { currency: 'USD' });
    assert.equal(a.count, 0);
    assert.equal(a.bestId, null);
    assert.deepEqual(a.verdict, []);
});

// ─── Travelpayouts normaliser + calendar ────────────────────────────────────

const TICKET: TpTicket = {
    origin: 'HEL',
    destination: 'BCN',
    origin_airport: 'HEL',
    destination_airport: 'BCN',
    price: 212,
    airline: 'AY',
    flight_number: '1653',
    departure_at: '2026-12-15T07:25:00+02:00',
    return_at: '2026-12-22T15:10:00+01:00',
    transfers: 0,
    return_transfers: 1,
    duration: 640,
    duration_to: 250,
    duration_back: 390,
    link: '/search/HEL1512BCN22121?t=AY17667',
};

test('travelpayouts: ticket becomes a round-trip option priced for all adults', () => {
    const f = tpTicketToFlight(TICKET, { adults: 2, currency: 'usd' })!;
    assert.equal(f.pricePerPerson, 212);
    assert.equal(f.price, 424);
    assert.equal(f.currency, 'USD');
    assert.deepEqual(f.flightNumbers, ['AY1653']);
    assert.equal(f.outbound.durationMin, 250);
    assert.equal(f.inbound?.durationMin, 390);
    assert.equal(f.totalDurationMin, 640);
    assert.equal(f.stops, 1, 'stops = most stops on any leg');
    assert.equal(f.isLive, false);
    assert.equal(f.bookUrl, 'https://www.aviasales.com/search/HEL1512BCN22121?t=AY17667');
});

test('travelpayouts: tickets without price or date are dropped', () => {
    assert.equal(tpTicketToFlight({ ...TICKET, price: 0 }, { adults: 1, currency: 'USD' }), null);
    assert.equal(tpTicketToFlight({ ...TICKET, departure_at: undefined }, { adults: 1, currency: 'USD' }), null);
});

test('travelpayouts: calendar keeps the same trip length and the cheapest per day', () => {
    const t = (dep: string, ret: string, price: number): TpTicket => ({ departure_at: `${dep}T10:00:00+02:00`, return_at: `${ret}T10:00:00+01:00`, price });
    const days = cheapestByDay(
        [t('2026-12-13', '2026-12-20', 180), t('2026-12-13', '2026-12-20', 150), t('2026-12-14', '2026-12-30', 50), t('2026-12-25', '2027-01-01', 90)],
        '2026-12-15',
        '2026-12-22',
    );
    assert.deepEqual(days, [
        { date: '2026-12-13', price: 150 },
        { date: '2026-12-25', price: 90 },
    ]);
    assert.deepEqual(nearbyDays(days, '2026-12-15'), [{ date: '2026-12-13', price: 150 }]);
    assert.deepEqual(windowMonths('2026-12-30'), ['2026-12', '2027-01']);
});

// ─── Duffel normaliser ──────────────────────────────────────────────────────

test('duffel: ISO durations and a two-segment offer', () => {
    assert.equal(isoDurationToMin('PT6H10M'), 370);
    assert.equal(isoDurationToMin('P1DT2H'), 1560);
    assert.equal(isoDurationToMin('nonsense'), null);
    const offer = {
        id: 'off_1',
        slices: [
            {
                origin: { iata_code: 'HEL' },
                destination: { iata_code: 'BCN' },
                duration: 'PT6H10M',
                segments: [
                    { departing_at: '2026-12-15T07:00:00', arriving_at: '2026-12-15T08:30:00', origin: { iata_code: 'HEL' }, destination: { iata_code: 'ARN' }, marketing_carrier: { iata_code: 'SK', name: 'SAS' }, marketing_carrier_flight_number: '711' },
                    { departing_at: '2026-12-15T09:40:00', arriving_at: '2026-12-15T12:10:00', origin: { iata_code: 'ARN' }, destination: { iata_code: 'BCN' }, marketing_carrier: { iata_code: 'SK', name: 'SAS' }, marketing_carrier_flight_number: '1581' },
                ],
            },
        ],
    };
    const f = duffelOfferToFlight(offer, { adults: 2, currency: 'USD', total: 400 })!;
    assert.equal(f.isLive, true);
    assert.equal(f.pricePerPerson, 200);
    assert.deepEqual(f.outbound.via, ['ARN']);
    assert.equal(f.outbound.stops, 1);
    assert.deepEqual(f.flightNumbers, ['SK711', 'SK1581']);
    assert.ok(f.bookUrl.startsWith('https://www.aviasales.com/search/HEL1512BCN2'));
});

test('dedupe: the same flight from two providers keeps the live one', () => {
    const recent = { ...tpTicketToFlight(TICKET, { adults: 1, currency: 'USD' })!, id: 'tp' };
    const live = { ...recent, id: 'duffel', isLive: true, price: 230, pricePerPerson: 230 };
    const out = dedupeFlights([recent, live]);
    assert.equal(out.length, 1);
    assert.equal(out[0].id, 'duffel');
});

// ─── LiteAPI normaliser + hotel ranking ─────────────────────────────────────

test('liteapi: cheapest room, refundable and breakfast flags', () => {
    const s = summarizeRates(
        {
            hotelId: 'h1',
            roomTypes: [
                { suggestedSellingPrice: { amount: 410, currency: 'USD' }, rates: [{ name: 'Double', boardType: 'RO', cancellationPolicies: { refundableTag: 'NRFN' } }] },
                { offerRetailRate: { amount: 360, currency: 'USD' }, rates: [{ name: 'Twin', boardType: 'BB', cancellationPolicies: { refundableTag: 'RFN' } }] },
            ],
        },
        'USD',
    )!;
    assert.equal(s.total, 360);
    assert.equal(s.roomName, 'Twin');
    assert.equal(s.refundable, true);
    assert.equal(s.breakfast, true);
    assert.equal(summarizeRates({ roomTypes: [] }, 'USD'), null);
});

test('liteapi: hotel gets per-night price, distance and partner URLs', () => {
    const h = liteHotelToRaw(
        { id: 'lp1', name: 'Hotel Sol', city: 'Barcelona', latitude: 41.3851, longitude: 2.1834, rating: 8.7, reviewCount: 1200, stars: 4, main_photo: 'https://img/x.jpg' },
        { total: 450, currency: 'USD', refundable: true, breakfast: false, roomName: 'Double' },
        { nights: 3, adults: 2, checkIn: '2026-12-15', checkOut: '2026-12-18', city: 'Barcelona', center: { lat: 41.3874, lng: 2.1686 } },
    );
    assert.equal(h.pricePerNight, 150);
    assert.equal(h.totalPrice, 450);
    assert.ok(h.distanceKm! > 1 && h.distanceKm! < 1.5, `distance ${h.distanceKm}`);
    assert.equal(brandForUrl(h.bookUrl), 'booking');
    assert.deepEqual(h.compareUrls.map(brandForUrl), ['agoda', 'tripcom']);
});

function hotel(id: string, pricePerNight: number, reviewScore: number | null, reviewCount: number, distanceKm: number | null): Omit<HotelOption, 'tags' | 'score'> {
    return {
        id,
        name: `Hotel ${id}`,
        stars: 3,
        reviewScore,
        reviewCount,
        address: null,
        lat: null,
        lng: null,
        distanceKm,
        photo: null,
        pricePerNight,
        totalPrice: pricePerNight * 2,
        currency: 'USD',
        nights: 2,
        roomName: null,
        refundable: false,
        breakfast: false,
        source: 'liteapi',
        book: { brand: 'booking', label: 'Booking.com', goUrl: '/api/go?y' },
        compare: [],
    };
}

test('hotels: tags and verdict', () => {
    const ranked = rankHotels([
        hotel('cheap', 60, 6.8, 300, 4),
        hotel('value', 95, 8.9, 2000, 1.2),
        hotel('lux', 320, 9.6, 800, 0.3),
        hotel('new', 90, 10, 2, 2), // perfect score, too few reviews to be "top rated"
    ]);
    const tagOf = (tag: string) => ranked.find((h) => h.tags.includes(tag as any))?.id;
    assert.equal(tagOf('cheapest'), 'cheap');
    assert.equal(tagOf('best-value'), 'value');
    assert.equal(tagOf('best-rated'), 'lux');
    assert.equal(tagOf('closest'), 'lux');
    const a = analyzeHotels(ranked, { currency: 'USD' });
    assert.equal(a.bestValueId, 'value');
    assert.equal(a.medianPerNight, 93);
    assert.ok(a.verdict[0].startsWith('Best value: Hotel value, $95/night'));
});

// ─── Partner links + /api/go signing ────────────────────────────────────────

test('affiliate: partner URL builders and host allowlist', () => {
    assert.equal(aviasalesSearchUrl({ origin: 'hel', destination: 'bcn', departDate: '2026-12-15', returnDate: '2026-12-22', adults: 2 }), 'https://www.aviasales.com/search/HEL1512BCN22122');
    assert.equal(aviasalesSearchUrl({ origin: 'HEL', destination: 'BCN', departDate: '2026-12-15', adults: 1 }), 'https://www.aviasales.com/search/HEL1512BCN1');
    assert.equal(aviasalesFromDataLink('https://evil.example/x'), null);
    assert.ok(bookingSearchUrl({ query: 'Hotel Sol, Barcelona', checkIn: '2026-12-15', checkOut: '2026-12-18', adults: 2 }).includes('ss=Hotel+Sol%2C+Barcelona'));
    assert.ok(agodaSearchUrl({ query: 'Barcelona', checkIn: '2026-12-15', checkOut: '2026-12-18', adults: 2 }).includes('los=3'));
    assert.equal(brandForUrl('https://www.booking.com/x'), 'booking');
    assert.equal(brandForUrl('https://booking.com.evil.example/x'), null);
    assert.equal(brandForUrl('http://www.booking.com/x'), null, 'https only');
    assert.equal(brandForUrl('javascript:alert(1)'), null);
});

test('go-link: signed links verify; tampered ones do not', () => {
    const url = 'https://www.aviasales.com/search/HEL1512BCN1';
    const sig = signGo(url, 'flight-search');
    assert.ok(verifyGo(url, 'flight-search', sig));
    assert.ok(!verifyGo('https://www.aviasales.com/search/HEL1512JFK1', 'flight-search', sig), 'different URL');
    assert.ok(!verifyGo(url, 'radar', sig), 'different surface');
    assert.ok(!verifyGo(url, 'flight-search', 'nothex'), 'malformed');
    const href = goLink(url, 'flight-search');
    const q = new URLSearchParams(href.split('?')[1]);
    assert.equal(q.get('u'), url);
    assert.ok(verifyGo(q.get('u')!, q.get('s')!, q.get('sig')!));
    assert.equal(partnerLink('https://example.com/x', 'radar'), null);
    assert.equal(partnerLink(url, 'radar')?.brand, 'aviasales');
});

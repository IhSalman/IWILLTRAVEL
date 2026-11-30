/**
 * Ranks results and writes the short "what should I pick" summary.
 * Pure and deterministic (no LLM, no network), so it also runs in the browser.
 */
import { formatDuration, formatMoney, median, shortDate, stopsLabel } from './format';
import type {
    CalendarDay,
    FlightAnalysis,
    FlightOption,
    FlightTag,
    HotelAnalysis,
    HotelOption,
    HotelTag,
} from './types';

const norm = (v: number, min: number, max: number) => (max > min ? (v - min) / (max - min) : 0);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const round3 = (v: number) => Math.round(v * 1000) / 1000;

// ─── Flights ────────────────────────────────────────────────────────────────

type UnrankedFlight = Omit<FlightOption, 'tags' | 'score'>;

/** Departure hour (local) from an ISO string, or null. */
function localHour(iso: string | null): number | null {
    const m = iso ? /T(\d{2}):/.exec(iso) : null;
    return m ? Number(m[1]) : null;
}

/** Score (price 60%, flying time 30%, stops 10%, small red-eye penalty) and tag, best first. */
export function rankFlights(list: UnrankedFlight[]): FlightOption[] {
    if (!list.length) return [];
    const prices = list.map((f) => f.pricePerPerson);
    const durs = list.map((f) => f.totalDurationMin).filter((d): d is number => d != null);
    const [minP, maxP] = [Math.min(...prices), Math.max(...prices)];
    const [minD, maxD] = durs.length ? [Math.min(...durs), Math.max(...durs)] : [0, 0];

    const ranked: FlightOption[] = list.map((f) => {
        const p = norm(f.pricePerPerson, minP, maxP);
        const t = f.totalDurationMin == null ? 0.5 : norm(f.totalDurationMin, minD, maxD);
        const s = Math.min(f.stops, 2) / 2;
        const hour = localHour(f.outbound.departAt);
        const redEye = hour != null && hour < 5 ? 0.05 : 0;
        return { ...f, tags: [], score: round3(1 - (0.6 * p + 0.3 * t + 0.1 * s) - redEye) };
    });

    const pick = (cmp: (a: FlightOption, b: FlightOption) => number) => [...ranked].sort(cmp)[0];
    const cheapest = pick((a, b) => a.pricePerPerson - b.pricePerPerson || (a.totalDurationMin ?? 1e9) - (b.totalDurationMin ?? 1e9));
    const withDur = ranked.filter((f) => f.totalDurationMin != null);
    const fastest = withDur.length
        ? [...withDur].sort((a, b) => a.totalDurationMin! - b.totalDurationMin! || a.pricePerPerson - b.pricePerPerson)[0]
        : null;
    const best = pick((a, b) => b.score - a.score || a.pricePerPerson - b.pricePerPerson);

    const add = (f: FlightOption | null, tag: FlightTag) => f && !f.tags.includes(tag) && f.tags.push(tag);
    add(best, 'best');
    add(cheapest, 'cheapest');
    if (ranked.length > 1) add(fastest, 'fastest');
    for (const f of ranked) if (f.stops === 0) add(f, 'direct');

    return ranked.sort((a, b) => b.score - a.score || a.pricePerPerson - b.pricePerPerson);
}

const carrierLabel = (f: FlightOption) => f.airlineNames.join(' + ') || f.airlines.join(' + ') || 'Airline';

function flightLine(f: FlightOption): string {
    const dur = formatDuration(f.totalDurationMin);
    return [carrierLabel(f), stopsLabel(f.stops), dur].filter(Boolean).join(', ');
}

export function analyzeFlights(
    options: FlightOption[],
    ctx: { currency: string; departDate?: string; calendar?: CalendarDay[]; monthDays?: CalendarDay[] } = { currency: 'USD' },
): FlightAnalysis {
    const money = (n: number) => formatMoney(n, ctx.currency);
    const calendar = ctx.calendar || [];
    const base: FlightAnalysis = {
        count: options.length,
        bestId: null,
        cheapestId: null,
        fastestId: null,
        directFrom: null,
        priceRange: null,
        verdict: [],
        priceLevel: null,
        dateTip: null,
        calendar,
    };
    if (!options.length) return base;

    const best = options.find((f) => f.tags.includes('best')) || options[0];
    const cheapest = options.find((f) => f.tags.includes('cheapest')) || best;
    const fastest = options.find((f) => f.tags.includes('fastest')) || null;
    const direct = options.filter((f) => f.stops === 0).sort((a, b) => a.pricePerPerson - b.pricePerPerson)[0] || null;
    const prices = options.map((f) => f.pricePerPerson);
    const verdict: string[] = [];

    verdict.push(`Best overall: ${flightLine(best)}, ${money(best.pricePerPerson)} per person.`);

    if (cheapest.id !== best.id) {
        const saving = best.pricePerPerson - cheapest.pricePerPerson;
        const extra =
            cheapest.totalDurationMin != null && best.totalDurationMin != null && cheapest.totalDurationMin > best.totalDurationMin
                ? `, but ${formatDuration(cheapest.totalDurationMin - best.totalDurationMin)} longer`
                : cheapest.stops > best.stops
                ? `, but ${stopsLabel(cheapest.stops).toLowerCase()}`
                : '';
        verdict.push(`Cheapest: ${carrierLabel(cheapest)} at ${money(cheapest.pricePerPerson)} (${money(saving)} less${extra}).`);
    }

    if (fastest && fastest.id !== best.id && fastest.id !== cheapest.id) {
        verdict.push(`Fastest: ${flightLine(fastest)} for ${money(fastest.pricePerPerson)}.`);
    }

    if (direct && cheapest.stops > 0) {
        verdict.push(`Direct flights from ${money(direct.pricePerPerson)} (${money(direct.pricePerPerson - cheapest.pricePerPerson)} more than the cheapest).`);
    } else if (!direct) {
        verdict.push('No direct flights found for this date.');
    }

    // Nearby dates: a different day that is clearly cheaper for the same trip.
    let dateTip: FlightAnalysis['dateTip'] = null;
    if (ctx.departDate && calendar.length) {
        const today = calendar.find((d) => d.date === ctx.departDate)?.price ?? cheapest.pricePerPerson;
        const better = calendar
            .filter((d) => d.date !== ctx.departDate)
            .sort((a, b) => a.price - b.price)[0];
        if (better && today - better.price >= Math.max(10, today * 0.05)) {
            dateTip = { date: better.date, price: better.price, saving: today - better.price };
            verdict.push(`Leaving ${shortDate(better.date)} instead saves about ${money(dateTip.saving)} per person.`);
        }
    }

    // Price level: where today's cheapest sits among this month's daily lows.
    let priceLevel: FlightAnalysis['priceLevel'] = null;
    const month = ctx.monthDays || [];
    if (month.length >= 7) {
        const cheaperDays = month.filter((d) => d.price < cheapest.pricePerPerson).length;
        const share = cheaperDays / month.length;
        priceLevel = share <= 0.33 ? 'low' : share >= 0.67 ? 'high' : 'typical';
        if (priceLevel === 'low') verdict.push('Good time to book: this date is among the cheapest this month.');
        if (priceLevel === 'high') verdict.push('This date is pricier than most days this month.');
    }

    return {
        ...base,
        bestId: best.id,
        cheapestId: cheapest.id,
        fastestId: fastest?.id ?? null,
        directFrom: direct?.pricePerPerson ?? null,
        priceRange: [Math.min(...prices), Math.max(...prices)],
        verdict,
        priceLevel,
        dateTip,
    };
}

// ─── Hotels ─────────────────────────────────────────────────────────────────

type UnrankedHotel = Omit<HotelOption, 'tags' | 'score'>;

const MIN_REVIEWS = 20;

/** Score (price 45%, guest rating 40%, distance 15%, small bonus for free cancellation/breakfast) and tag. */
export function rankHotels(list: UnrankedHotel[]): HotelOption[] {
    if (!list.length) return [];
    const prices = list.map((h) => h.pricePerNight);
    const [minP, maxP] = [Math.min(...prices), Math.max(...prices)];

    const ranked: HotelOption[] = list.map((h) => {
        const p = norm(h.pricePerNight, minP, maxP);
        let r = h.reviewScore == null ? 0.4 : clamp01((h.reviewScore - 6) / 4);
        if ((h.reviewCount ?? 0) < MIN_REVIEWS) r *= 0.7;
        const d = h.distanceKm == null ? 0.5 : clamp01(h.distanceKm / 10);
        const score = 0.45 * (1 - p) + 0.4 * r + 0.15 * (1 - d) + (h.refundable ? 0.03 : 0) + (h.breakfast ? 0.02 : 0);
        return { ...h, tags: [], score: round3(score) };
    });

    const add = (h: HotelOption | undefined, tag: HotelTag) => h && !h.tags.includes(tag) && h.tags.push(tag);
    const by = (cmp: (a: HotelOption, b: HotelOption) => number, list2 = ranked) => [...list2].sort(cmp)[0];

    add(by((a, b) => b.score - a.score), 'best-value');
    add(by((a, b) => a.pricePerNight - b.pricePerNight || (b.reviewScore ?? 0) - (a.reviewScore ?? 0)), 'cheapest');
    const reviewed = ranked.filter((h) => h.reviewScore != null && (h.reviewCount ?? 0) >= MIN_REVIEWS);
    if (reviewed.length) add(by((a, b) => b.reviewScore! - a.reviewScore! || a.pricePerNight - b.pricePerNight, reviewed), 'best-rated');
    const located = ranked.filter((h) => h.distanceKm != null);
    if (located.length > 1) add(by((a, b) => a.distanceKm! - b.distanceKm!, located), 'closest');
    for (const h of ranked) {
        if (h.refundable) add(h, 'free-cancellation');
        if (h.breakfast) add(h, 'breakfast');
    }

    return ranked.sort((a, b) => b.score - a.score || a.pricePerNight - b.pricePerNight);
}

function hotelFacts(h: HotelOption): string {
    const parts: string[] = [];
    if (h.reviewScore != null) parts.push(`${h.reviewScore.toFixed(1)}/10${h.reviewCount ? ` from ${h.reviewCount.toLocaleString('en-US')} reviews` : ''}`);
    if (h.distanceKm != null) parts.push(`${h.distanceKm < 1 ? `${Math.round(h.distanceKm * 1000)} m` : `${h.distanceKm.toFixed(1)} km`} from the centre`);
    return parts.join(', ');
}

export function analyzeHotels(options: HotelOption[], ctx: { currency: string } = { currency: 'USD' }): HotelAnalysis {
    const money = (n: number) => formatMoney(n, ctx.currency);
    const base: HotelAnalysis = {
        count: options.length,
        bestValueId: null,
        cheapestId: null,
        bestRatedId: null,
        closestId: null,
        medianPerNight: null,
        priceRange: null,
        refundableCount: 0,
        verdict: [],
    };
    if (!options.length) return base;

    const find = (tag: HotelTag) => options.find((h) => h.tags.includes(tag)) || null;
    const bestValue = find('best-value') || options[0];
    const cheapest = find('cheapest');
    const bestRated = find('best-rated');
    const closest = find('closest');
    const prices = options.map((h) => h.pricePerNight);
    const med = median(prices);
    const refundableCount = options.filter((h) => h.refundable).length;
    const verdict: string[] = [];

    const facts = hotelFacts(bestValue);
    verdict.push(`Best value: ${bestValue.name}, ${money(bestValue.pricePerNight)}/night${facts ? ` (${facts})` : ''}.`);
    if (cheapest && cheapest.id !== bestValue.id) {
        const rating = cheapest.reviewScore != null ? `, rated ${cheapest.reviewScore.toFixed(1)}` : '';
        verdict.push(`Cheapest: ${cheapest.name} at ${money(cheapest.pricePerNight)}/night${rating}.`);
    }
    if (bestRated && bestRated.id !== bestValue.id) {
        verdict.push(`Top rated: ${bestRated.name} (${bestRated.reviewScore!.toFixed(1)}/10) at ${money(bestRated.pricePerNight)}/night.`);
    }
    if (closest && closest.id !== bestValue.id && closest.distanceKm != null) {
        verdict.push(`Most central: ${closest.name}, ${closest.distanceKm < 1 ? `${Math.round(closest.distanceKm * 1000)} m` : `${closest.distanceKm.toFixed(1)} km`} from the centre, ${money(closest.pricePerNight)}/night.`);
    }
    if (med != null) {
        verdict.push(`Typical price here: ${money(med)}/night. ${refundableCount} of ${options.length} offer free cancellation.`);
    }

    return {
        ...base,
        bestValueId: bestValue.id,
        cheapestId: cheapest?.id ?? null,
        bestRatedId: bestRated?.id ?? null,
        closestId: closest?.id ?? null,
        medianPerNight: med,
        priceRange: [Math.min(...prices), Math.max(...prices)],
        refundableCount,
        verdict,
    };
}

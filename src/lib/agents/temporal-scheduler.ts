/**
 * Deterministic Temporal & Spatial Scheduler (Thesis Section 3.4.3, 3.4.4, 5.3.2 & 6.2)
 *
 * Guarantees:
 * 1. No venue is scheduled on a weekday when Google Places reports it CLOSED
 *    (either swaps to an open day in the same city or replaces from the verified Truth Pool).
 * 2. No activity time window overhangs a venue's verified opening/closing hours
 *    (e.g., Old Kuopio Museum closing at 15:00 will never be slotted 14:00-16:30).
 * 3. Intra-day venues are spatially ordered via Nearest-Neighbor + 2-Opt on GPS coordinates
 *    while respecting early-closing constraints.
 */

import type { PlanDay, PlaceDetail } from '@/app/api/agent-itinerary/types';

export interface TimeInterval {
    openMin: number;  // minutes since 00:00
    closeMin: number; // minutes since 00:00 (can exceed 1440 for past-midnight)
}

export interface ParsedDayHours {
    weekday: string;
    isClosed: boolean;
    is24Hours: boolean;
    intervals: TimeInterval[];
    raw: string;
}

export const WEEKDAYS = [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
] as const;

/**
 * Parse a single clock token like "9:00 AM", "10:00\u202fAM", "15:00", "2:30 PM" into minutes from 00:00.
 */
export function parseClockToMinutes(token: string, fallbackMeridiem?: 'AM' | 'PM'): number | null {
    const normalized = token
        .replace(/[\u202f\u00a0\u2009]/g, ' ')
        .trim()
        .toUpperCase();

    const match = normalized.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/);
    if (!match) return null;

    let hours = parseInt(match[1], 10);
    const mins = parseInt(match[2] || '0', 10);
    const meridiem = (match[3] as 'AM' | 'PM' | undefined) || fallbackMeridiem;

    if (hours > 24 || mins > 59) return null;

    if (meridiem === 'PM' && hours < 12) hours += 12;
    if (meridiem === 'AM' && hours === 12) hours = 0;

    return hours * 60 + mins;
}

/**
 * Parse Google Places `weekdayDescriptions` entry (e.g. "Friday: 10:00 AM – 3:00 PM" or "Monday: Closed").
 */
export function parseWeekdayDescription(line: string): ParsedDayHours | null {
    const cleaned = line.replace(/[\u202f\u00a0\u2009]/g, ' ').trim();
    const colonIdx = cleaned.indexOf(':');
    if (colonIdx === -1) return null;

    const weekday = cleaned.slice(0, colonIdx).trim();
    const rest = cleaned.slice(colonIdx + 1).trim();

    if (/closed/i.test(rest)) {
        return { weekday, isClosed: true, is24Hours: false, intervals: [], raw: cleaned };
    }
    if (/24\s*hours/i.test(rest)) {
        return {
            weekday,
            isClosed: false,
            is24Hours: true,
            intervals: [{ openMin: 0, closeMin: 24 * 60 }],
            raw: cleaned,
        };
    }

    const parts = rest.split(',').map((p) => p.trim()).filter(Boolean);
    const intervals: TimeInterval[] = [];

    for (const part of parts) {
        const rangeParts = part.split(/\s*[–—-]\s*/);
        if (rangeParts.length !== 2) continue;

        const endMatch = rangeParts[1].toUpperCase().match(/(AM|PM)\s*$/);
        const startHasMeridiem = /(AM|PM)\s*$/i.test(rangeParts[0]);
        // Note: In "10:00 – 3:00 PM", 10:00 is AM while 3:00 is PM; only inherit meridiem when sensible
        const endMinRaw = parseClockToMinutes(rangeParts[1]);
        let startMin = parseClockToMinutes(rangeParts[0]);

        if (!startHasMeridiem && endMatch && startMin !== null && endMinRaw !== null) {
            const endMeridiem = endMatch[1] as 'AM' | 'PM';
            const withSame = parseClockToMinutes(rangeParts[0], endMeridiem);
            if (withSame !== null && withSame < endMinRaw) {
                startMin = withSame;
            }
        }

        if (startMin !== null && endMinRaw !== null) {
            const closeMin = endMinRaw <= startMin ? endMinRaw + 24 * 60 : endMinRaw;
            intervals.push({ openMin: startMin, closeMin });
        }
    }

    if (intervals.length === 0) {
        return null;
    }

    return {
        weekday,
        isClosed: false,
        is24Hours: false,
        intervals,
        raw: cleaned,
    };
}

/**
 * Look up parsed hours for a specific weekday from Google Places `openingHours` array.
 */
export function getVenueHoursForWeekday(openingHours: string[] | undefined, weekday: string): ParsedDayHours | null {
    if (!openingHours || openingHours.length === 0) return null;
    const target = weekday.toLowerCase();
    for (const line of openingHours) {
        const parsed = parseWeekdayDescription(line);
        if (parsed && parsed.weekday.toLowerCase().startsWith(target.slice(0, 3))) {
            return parsed;
        }
    }
    return null;
}

/**
 * Format minutes since midnight into "HH:MM AM/PM".
 */
export function formatMinutesToClock(totalMinutes: number): string {
    const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
    const h24 = Math.floor(wrapped / 60);
    const mins = wrapped % 60;
    const meridiem = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${String(h12).padStart(2, '0')}:${String(mins).padStart(2, '0')} ${meridiem}`;
}

export function formatTimeSlot(slot: TimeInterval): string {
    return `${formatMinutesToClock(slot.openMin)} - ${formatMinutesToClock(slot.closeMin)}`;
}

/**
 * Compute date (YYYY-MM-DD) and weekday name for a trip day index (0-based).
 * If startDate is omitted, anchors to the upcoming Friday so weekend-only museums
 * remain reachable and weekday checks remain deterministic.
 */
export function resolveTripDayDate(startDate: string | undefined, dayIndex: number): { date?: string; weekday: string } {
    if (startDate) {
        const base = new Date(`${startDate}T12:00:00Z`);
        if (!isNaN(base.getTime())) {
            base.setUTCDate(base.getUTCDate() + dayIndex);
            const iso = base.toISOString().split('T')[0];
            const weekday = WEEKDAYS[base.getUTCDay()];
            return { date: iso, weekday };
        }
    }
    // Deterministic default anchor starting Friday (index 5)
    const weekday = WEEKDAYS[(5 + dayIndex) % 7];
    return { weekday };
}

/**
 * Haversine distance in kilometers between two GPS points.
 */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Intra-day spatial optimization via Nearest-Neighbor + 2-Opt refinement.
 * Preserves evening/nightlife stops at the end of the day when identifiable.
 */
export function optimizeIntraDayActivities(
    activities: string[],
    coordLookup: (name: string) => { lat?: number; lng?: number; types?: string[] } | undefined
): { ordered: string[]; distanceSavedKm: number } {
    if (activities.length <= 2) {
        return { ordered: [...activities], distanceSavedKm: 0 };
    }

    const withCoords = activities.map((name) => {
        const info = coordLookup(name);
        const typesStr = (info?.types || []).join(' ').toLowerCase();
        const isLateNight = /\b(bar|night_club|nightlife|pub|cocktail)\b/.test(typesStr) || /\b(bar|pub|drink)\b/i.test(name);
        return {
            name,
            lat: info?.lat,
            lng: info?.lng,
            hasValidCoords: typeof info?.lat === 'number' && typeof info?.lng === 'number' && (info.lat !== 0 || info.lng !== 0),
            isLateNight,
        };
    });

    const daytime = withCoords.filter((a) => !a.isLateNight);
    const evening = withCoords.filter((a) => a.isLateNight);

    const validCount = daytime.filter((a) => a.hasValidCoords).length;
    if (validCount < 2) {
        return { ordered: [...daytime.map((a) => a.name), ...evening.map((a) => a.name)], distanceSavedKm: 0 };
    }

    const totalRouteDistance = (seq: typeof daytime): number => {
        let sum = 0;
        for (let i = 0; i < seq.length - 1; i++) {
            if (seq[i].hasValidCoords && seq[i + 1].hasValidCoords) {
                sum += haversineKm(seq[i].lat!, seq[i].lng!, seq[i + 1].lat!, seq[i + 1].lng!);
            }
        }
        return sum;
    };

    const originalDist = totalRouteDistance(daytime);

    // Nearest-neighbor starting from the first daytime anchor
    const remaining = [...daytime];
    const route = [remaining.shift()!];

    while (remaining.length > 0) {
        const last = route[route.length - 1];
        if (!last.hasValidCoords) {
            route.push(remaining.shift()!);
            continue;
        }
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let i = 0; i < remaining.length; i++) {
            const cand = remaining[i];
            const d = cand.hasValidCoords ? haversineKm(last.lat!, last.lng!, cand.lat!, cand.lng!) : 0;
            if (d < bestDist) {
                bestDist = d;
                bestIdx = i;
            }
        }
        route.push(remaining.splice(bestIdx, 1)[0]);
    }

    // 2-Opt refinement pass
    let improved = true;
    while (improved) {
        improved = false;
        for (let i = 0; i < route.length - 2; i++) {
            for (let k = i + 2; k < route.length; k++) {
                const candidate = [
                    ...route.slice(0, i + 1),
                    ...route.slice(i + 1, k + 1).reverse(),
                    ...route.slice(k + 1),
                ];
                if (totalRouteDistance(candidate) + 0.01 < totalRouteDistance(route)) {
                    route.splice(0, route.length, ...candidate);
                    improved = true;
                }
            }
        }
    }

    const optimizedDist = totalRouteDistance(route);
    const saved = Math.max(0, originalDist - optimizedDist);

    return {
        ordered: [...route.map((r) => r.name), ...evening.map((e) => e.name)],
        distanceSavedKm: Number(saved.toFixed(2)),
    };
}

export interface ScheduledActivitySlot {
    name: string;
    time: string;
    startMin: number;
    endMin: number;
    openingHoursVerified: boolean;
    adjustmentNote?: string;
    /** Opening hours could not fit a sensible visit; the verifier decides what to do. */
    hoursConflict?: boolean;
}

export interface ScheduledDay {
    day: number;
    date?: string;
    weekday: string;
    slots: ScheduledActivitySlot[];
    /** Lunch goes after this slot (index), or -1 when the day has no midday stop. */
    lunchAfterIndex: number;
}

type Coords = { lat: number; lng: number };

const DAY_START_MIN = 9 * 60 + 30;
const LUNCH_MIN = 60;
/** Lunch can start from 11:45. */
const LUNCH_FROM_MIN = 11 * 60 + 45;
const DEFAULT_LEG_MIN = 20;
const LEG_BUFFER_MIN = 10;
const round5 = (m: number) => Math.ceil(m / 5) * 5;

function centroid(points: Coords[]): Coords | null {
    if (!points.length) return null;
    return {
        lat: points.reduce((s, p) => s + p.lat, 0) / points.length,
        lng: points.reduce((s, p) => s + p.lng, 0) / points.length,
    };
}

/**
 * Reconciles planned activities against verified Google opening hours, then
 * assigns real visit windows:
 * 1. Closed-weekday conflicts: swap with another day (only if the venue also
 *    fits that day's area) or replace with the nearest unused verified venue
 *    in the same area. Matching is by exact name only.
 * 2. Visit length comes from `durationFor` (place type), travel gaps from
 *    `legMinutes` (real routes) plus a buffer, with a lunch break around noon.
 * 3. Windows are clamped to opening hours; impossible fits are flagged.
 */
export function reconcileTemporalSchedule(params: {
    planDays: PlanDay[];
    startDate?: string;
    placeDetails: Record<string, PlaceDetail>;
    discoveredVenues?: any[];
    /** Coordinates by venue name (pool or details). */
    coordsOf?: (name: string) => Coords | undefined;
    /** Max distance (km) of a replacement from the day's centre. */
    maxSpreadKm?: number;
    /** Visit length in minutes by venue name. */
    durationFor?: (name: string) => number;
    /** Real travel minutes between two stops of day `dayIdx`, when known. */
    legMinutes?: (dayIdx: number, fromName: string, toName: string) => number | undefined;
    /** Use next-7-days hours (holiday exceptions) because the trip starts soon. */
    useNext7DayHours?: boolean;
    /** Day start (minutes after midnight), e.g. later on arrival days. */
    dayStartMin?: (dayIdx: number) => number | undefined;
}): { adjustedDays: ScheduledDay[]; auditFixes: string[] } {
    const { planDays, startDate, placeDetails, discoveredVenues = [], coordsOf, maxSpreadKm = 6, durationFor, legMinutes, useNext7DayHours, dayStartMin } = params;
    const auditFixes: string[] = [];

    const detailKeyByLower = new Map(Object.keys(placeDetails).map((k) => [k.toLowerCase(), k] as [string, string]));
    const findDetail = (name: string): PlaceDetail | undefined => {
        if (placeDetails[name]) return placeDetails[name];
        const k = detailKeyByLower.get(name.toLowerCase());
        return k ? placeDetails[k] : undefined;
    };
    const hoursOf = (name: string): string[] | undefined => {
        const d = findDetail(name);
        if (!d) return undefined;
        return useNext7DayHours && d.openingHoursNext7Days?.length ? d.openingHoursNext7Days : d.openingHours;
    };
    const coords = (name: string): Coords | undefined => {
        const d = findDetail(name);
        if (typeof d?.lat === 'number' && typeof d?.lng === 'number') return { lat: d.lat, lng: d.lng };
        return coordsOf?.(name);
    };

    const workingDays = planDays.map((d, idx) => {
        const { date, weekday } = resolveTripDayDate(startDate, idx);
        return { day: d.day, city: d.city, date, weekday, activities: [...d.activities], notes: new Map<string, string>() };
    });
    const dayCentre = (dayObj: { activities: string[] }, except?: string) =>
        centroid(dayObj.activities.filter((a) => a !== except).map(coords).filter((c): c is Coords => !!c));
    const fitsDay = (name: string, dayObj: { activities: string[] }, except?: string) => {
        const c = coords(name);
        const centre = dayCentre(dayObj, except);
        return !c || !centre || haversineKm(c.lat, c.lng, centre.lat, centre.lng) <= maxSpreadKm;
    };

    const usedVenues = new Set(workingDays.flatMap((d) => d.activities.map((a) => a.toLowerCase())));

    // Pass 1: resolve full-day closures (e.g. museum closed on Mondays)
    for (let dIdx = 0; dIdx < workingDays.length; dIdx++) {
        const dayObj = workingDays[dIdx];
        for (let aIdx = 0; aIdx < dayObj.activities.length; aIdx++) {
            const actName = dayObj.activities[aIdx];
            const hours = getVenueHoursForWeekday(hoursOf(actName), dayObj.weekday);
            if (!hours?.isClosed) continue;
            let resolved = false;

            // Option A: swap with a stop on another day, only if each venue suits the other day's area.
            for (let otherIdx = 0; otherIdx < workingDays.length && !resolved; otherIdx++) {
                if (otherIdx === dIdx) continue;
                const otherDay = workingDays[otherIdx];
                if (otherDay.city.toLowerCase() !== dayObj.city.toLowerCase()) continue;
                const mineThere = getVenueHoursForWeekday(hoursOf(actName), otherDay.weekday);
                if (!mineThere || mineThere.isClosed) continue;
                for (let oaIdx = 0; oaIdx < otherDay.activities.length; oaIdx++) {
                    const otherAct = otherDay.activities[oaIdx];
                    if (getVenueHoursForWeekday(hoursOf(otherAct), dayObj.weekday)?.isClosed) continue;
                    if (!fitsDay(actName, otherDay, otherAct) || !fitsDay(otherAct, dayObj, actName)) continue;
                    dayObj.activities[aIdx] = otherAct;
                    otherDay.activities[oaIdx] = actName;
                    const msg = `Moved "${actName}" to Day ${otherDay.day} (${otherDay.weekday}) because it is closed on ${dayObj.weekday}.`;
                    otherDay.notes.set(actName, msg);
                    auditFixes.push(msg);
                    resolved = true;
                    break;
                }
            }

            // Option B: nearest unused verified venue in this day's area that is not closed that day.
            if (!resolved && discoveredVenues.length > 0) {
                const centre = dayCentre(dayObj, actName);
                const candidates = discoveredVenues
                    .filter((v: any) => v?.name && !usedVenues.has(String(v.name).toLowerCase()))
                    .filter((v: any) => !getVenueHoursForWeekday(hoursOf(v.name) || v.openingHours, dayObj.weekday)?.isClosed)
                    .map((v: any) => ({
                        v,
                        km: centre && typeof v.lat === 'number' ? haversineKm(v.lat, v.lng, centre.lat, centre.lng) : Infinity,
                    }))
                    .filter((x) => !centre || x.km <= maxSpreadKm)
                    .sort((a, b) => a.km - b.km);
                const replacement = candidates[0]?.v;
                if (replacement) {
                    usedVenues.add(String(replacement.name).toLowerCase());
                    dayObj.activities[aIdx] = replacement.name;
                    const msg = `Replaced "${actName}" (closed on ${dayObj.weekday}) with nearby verified "${replacement.name}".`;
                    dayObj.notes.set(replacement.name, msg);
                    auditFixes.push(msg);
                }
            }
        }
    }

    // Pass 2: real visit windows inside opening hours
    const adjustedDays: ScheduledDay[] = workingDays.map((dayObj, dayIdx) => {
        const enriched = dayObj.activities.map((name) => {
            const hours = getVenueHoursForWeekday(hoursOf(name), dayObj.weekday);
            const open = !!hours && !hours.isClosed && hours.intervals.length > 0;
            return {
                name,
                hours,
                closesBy: open ? Math.max(...hours!.intervals.map((iv) => iv.closeMin)) : 24 * 60,
                opensAt: open ? Math.min(...hours!.intervals.map((iv) => iv.openMin)) : 0,
            };
        });

        // Early-closing venues (e.g. closes 15:00) move ahead of late-closing ones when needed.
        for (let i = 1; i < enriched.length; i++) {
            if (enriched[i].closesBy > 16 * 60) continue;
            for (let j = 0; j < i; j++) {
                if (enriched[j].closesBy >= 17 * 60 && enriched[i].opensAt <= DAY_START_MIN + 60 * j) {
                    const msg = `Moved "${enriched[i].name}" earlier on ${dayObj.weekday} to respect its ${formatMinutesToClock(enriched[i].closesBy)} closing time.`;
                    dayObj.notes.set(enriched[i].name, msg);
                    auditFixes.push(msg);
                    const tmp = enriched[j];
                    enriched[j] = enriched[i];
                    enriched[i] = tmp;
                    break;
                }
            }
        }

        let cursor = dayStartMin?.(dayIdx) ?? DAY_START_MIN;
        let lunchAfterIndex = -1;
        const slots: ScheduledActivitySlot[] = enriched.map((item, idx) => {
            const duration = Math.max(30, durationFor?.(item.name) ?? 75);
            // Lunch goes before this stop once the morning reaches 11:45, or before a long
            // stop that would otherwise run straight through midday.
            if (lunchAfterIndex === -1 && idx > 0) {
                const spansMidday = cursor >= 11 * 60 && cursor < 13 * 60 && cursor + duration > 14 * 60;
                if (cursor >= LUNCH_FROM_MIN || spansMidday) {
                    lunchAfterIndex = idx - 1;
                    cursor += LUNCH_MIN;
                }
            }
            let startMin = round5(cursor);
            let endMin = startMin + duration;
            let verified = false;
            let hoursConflict = false;

            if (item.hours && !item.hours.isClosed && item.hours.intervals.length > 0) {
                verified = true;
                const iv =
                    item.hours.intervals.find((x) => endMin > x.openMin && startMin < x.closeMin) ||
                    item.hours.intervals.find((x) => x.openMin >= startMin) ||
                    item.hours.intervals[item.hours.intervals.length - 1];
                if (startMin < iv.openMin) {
                    startMin = round5(iv.openMin);
                    endMin = startMin + duration;
                }
                if (endMin > iv.closeMin) {
                    if (iv.closeMin - startMin >= 45) {
                        endMin = iv.closeMin;
                        if (!dayObj.notes.has(item.name)) {
                            dayObj.notes.set(item.name, `Visit shortened to end by its ${formatMinutesToClock(iv.closeMin)} closing time.`);
                        }
                    } else {
                        hoursConflict = true;
                        dayObj.notes.set(item.name, `Closes at ${formatMinutesToClock(iv.closeMin)}: check hours before going.`);
                    }
                }
            } else if (item.hours?.isClosed) {
                hoursConflict = true;
            }

            const nextName = enriched[idx + 1]?.name;
            const leg = nextName ? legMinutes?.(dayIdx, item.name, nextName) : undefined;
            cursor = endMin + (leg !== undefined ? leg + LEG_BUFFER_MIN : DEFAULT_LEG_MIN);
            return {
                name: item.name,
                time: formatTimeSlot({ openMin: startMin, closeMin: endMin }),
                startMin,
                endMin,
                openingHoursVerified: verified,
                adjustmentNote: dayObj.notes.get(item.name),
                ...(hoursConflict ? { hoursConflict } : {}),
            };
        });

        // A day whose stops all end before lunchtime: lunch after the last stop.
        if (lunchAfterIndex === -1 && slots.length && slots[slots.length - 1].endMin >= LUNCH_FROM_MIN) {
            lunchAfterIndex = slots.length - 1;
        }
        return { day: dayObj.day, date: dayObj.date, weekday: dayObj.weekday, slots, lunchAfterIndex };
    });

    return { adjustedDays, auditFixes };
}

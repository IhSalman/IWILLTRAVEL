/**
 * Agent 8: Composer
 *
 * Assembles the final itinerary from verified data. Facts (names, addresses,
 * coordinates, ratings, hours, visit length, price level, accessibility, maps
 * links, travel times, restaurants) come from Google / Wikipedia data and the
 * schedule. The LLM only writes narrative (titles, descriptions, tips), and is
 * given nothing but verified facts to write from.
 */

import { generateStructuredWithRetry, type UsageContext } from '@/utils/ai-config';
import { Agent8CreativeOutputSchema, FinalItinerarySchema } from '../schemas';
import { calculateTravelTime } from '../tools';
import { costLabel, formatDuration } from '@/lib/agents/visit-facts';
import { checkPlace } from '@/lib/geo/geo-gate';
import type { ComposerInput, ExperienceDay, FinalActivity, FinalItinerary, PlaceSearchResult, PoolVenue, Verification } from '../types';
import type { DayRouteLeg } from './schedule';

const humanType = (t?: string | null) => (t ? t.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '');

function legText(leg: DayRouteLeg | null | undefined): string {
    if (!leg) return '';
    const how = leg.mode === 'DRIVE' ? 'drive' : leg.mode === 'TRANSIT' ? 'by public transport' : 'walk';
    const lines = leg.transitLines?.length ? ` (${leg.transitLines.join(', ')})` : '';
    return `${leg.minutes} min ${how}${lines} · ${leg.distanceKm} km to the next stop`;
}

export async function finalComposerAgent(data: ComposerInput, usage?: UsageContext): Promise<FinalItinerary> {
    console.log('[Agent 8: Composer] Assembling the itinerary from verified data...');
    const { input, plan, research, schedule, experiences, flightAnalysis, budgetCheck, optimizedRoute, sustainability } = data;
    const dest = input.resolvedDestination;
    const destName = dest?.name || input.destination;
    const pool: PoolVenue[] = input.discoveredVenues || [];
    const venueById = new Map(pool.map((v) => [v.placeId, v] as [string, PoolVenue]));
    const venueByLower = new Map(pool.map((v) => [v.name.toLowerCase(), v] as [string, PoolVenue]));

    // ── Travel times for legs the routing step did not fill (one call per pair, cached) ──
    const mode: DayRouteLeg['mode'] = input.transport === 'public' ? 'TRANSIT' : input.transport === 'rental' ? 'DRIVE' : 'WALK';
    const coordsOf = (name: string) => {
        const d = research.placeDetails[name];
        if (typeof d?.lat === 'number' && typeof d?.lng === 'number') return { lat: d.lat, lng: d.lng };
        const v = venueByLower.get(name.toLowerCase());
        return v ? { lat: v.lat, lng: v.lng } : null;
    };
    await Promise.all(
        schedule.days.flatMap((day) =>
            day.stops.slice(0, -1).map(async (stop, i) => {
                if (day.legs[i]) return;
                const a = coordsOf(stop.name);
                const b = coordsOf(day.stops[i + 1].name);
                if (!a || !b) return;
                const r = await calculateTravelTime({ originLat: a.lat, originLng: a.lng, destinationLat: b.lat, destinationLng: b.lng, travelMode: mode }).catch(() => null);
                if (r) day.legs[i] = { fromPlaceId: stop.placeId, toPlaceId: day.stops[i + 1].placeId, mode, minutes: r.minutes, distanceKm: r.distanceKm };
            }),
        ),
    );

    // ── Verified facts for the writer ──
    const allStops = schedule.days.flatMap((d) => d.stops);
    const describe = allStops.slice(0, 28);
    const factLine = (name: string) => {
        const d = research.placeDetails[name];
        const v = venueByLower.get(name.toLowerCase());
        const facts = [
            humanType(d?.primaryType || v?.primaryType),
            v?.wiki?.description ? `Wikipedia: ${v.wiki.description}` : '',
            d?.summary ? `Google: ${d.summary}` : '',
            d?.topReviews?.[0]?.text ? `Visitor review: "${d.topReviews[0].text.slice(0, 160)}"` : '',
        ].filter(Boolean);
        return `- "${name}": ${facts.join(' | ') || 'no extra facts'}`;
    };
    const dayLines = schedule.days
        .map((d, i) => `Day ${d.day} (${d.weekday}) — ${plan.plan[i]?.neighborhood || destName}: ${d.stops.map((s) => s.name).join(', ')}`)
        .join('\n');

    const creativePrompt = `You write short, accurate travel copy for a ${input.days}-day trip to ${dest?.label || input.destination}.
Traveller: ${input.travelerType} | Budget: ${input.budget} | Style: ${input.travelStyle} | Interests: ${input.interests.join(', ') || 'sightseeing'}

DAYS (fixed — do not change):
${dayLines}

VERIFIED FACTS PER PLACE (write only from these and widely known facts about the place):
${describe.map((s) => factLine(s.name)).join('\n')}

RULES:
- Never state prices, opening hours, distances, travel times, phone numbers or dates; the app shows verified values for those.
- Never mention places that are not in the DAYS list.
- If you are unsure about a detail, leave it out.
- Keys in "activityDescriptions" must be exactly the place names above.

Return ONLY this JSON:
{
  "title": "6-9 word trip title",
  "overview": "3 sentences naming 2-3 places from the days above",
  "bestTimeToVisit": "Seasons that suit ${destName}, in one sentence",
  "whyThisPlan": ["reason based on how the days are grouped", "reason based on the interests", "practical reason"],
  "travelTips": ["practical tip for ${destName}", "getting-around tip", "etiquette tip"],
  "localCustoms": ["custom", "dining etiquette", "tipping norm"],
  "safetyAdvice": ["general safety tip", "health or weather tip"],
  "budgetTips": ["saving tip", "saving tip"],
  "dayThemes": [${schedule.days.map((d) => `"theme for Day ${d.day}"`).join(', ')}],
  "activityDescriptions": {
${describe.map((s) => `    "${s.name}": { "description": "2-3 sentences", "highlights": ["what to see", "what to see"], "tip": "one practical visiting tip" }`).join(',\n')}
  }
}`;

    let creative: any = {};
    try {
        const result = await generateStructuredWithRetry(creativePrompt, Agent8CreativeOutputSchema, { role: 'creative', maxRetries: 2, usage });
        creative = { ...result.data, _tokens: { ...result.usage, model: result.model } };
    } catch (err: any) {
        console.warn('[Agent 8: Composer] Writer failed; using verified summaries only:', err.message);
    }
    const descs: Record<string, any> = creative.activityDescriptions || {};
    const descFor = (name: string) => descs[name] || descs[Object.keys(descs).find((k) => k.toLowerCase() === name.toLowerCase()) || ''] || {};

    const checkedAt = new Date().toISOString();
    const placeUrl = (p: { name: string; placeId?: string; googleMapsUri?: string | null }) =>
        p.googleMapsUri ||
        (p.placeId
            ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name)}&query_place_id=${p.placeId}`
            : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${p.name} ${destName}`)}`);

    const days = schedule.days.map((sDay, dayIdx) => {
        const planDay = plan.plan[dayIdx];
        const neighborhood = planDay?.neighborhood || destName;
        const expDay = experiences.experiences.find((e: ExperienceDay) => e.day === sDay.day);

        const activities: FinalActivity[] = sDay.stops.map((stop, i) => {
            const d = research.placeDetails[stop.name];
            const v = (stop.placeId && venueById.get(stop.placeId)) || venueByLower.get(stop.name.toLowerCase());
            const desc = descFor(stop.name);
            const lat = d?.lat ?? v?.lat;
            const lng = d?.lng ?? v?.lng;
            const placeId = d?.placeId || v?.placeId || stop.placeId;
            const googleMapsUri = d?.googleMapsUri || v?.googleMapsUri || null;
            const gate = dest
                ? checkPlace({ lat, lng, countryCode: d?.countryCode || v?.countryCode, businessStatus: d?.businessStatus ?? v?.businessStatus, primaryType: d?.primaryType || v?.primaryType, types: v?.types }, dest)
                : null;
            const checks: string[] = [...(gate?.checks || [])];
            if (stop.openingHoursVerified && !stop.hoursConflict) checks.push('open_at_time');
            if (d) checks.push('details_by_place_id');
            const verification: Verification = {
                status: gate?.ok && placeId && d ? 'verified' : 'needs_check',
                sources: ['google_places', ...(v?.wiki ? ['wikipedia'] : [])],
                checks,
                checkedAt,
            };
            const leg = sDay.legs[i];
            const factual = [v?.wiki?.description, d?.summary].filter(Boolean).join('. ');
            return {
                time: stop.time,
                title: stop.name,
                placeId,
                googleMapsUri,
                verification,
                description: typeof desc.description === 'string' && desc.description.length > 40 ? desc.description : factual,
                highlights: Array.isArray(desc.highlights) ? desc.highlights.slice(0, 4) : [],
                photoUrl: d?.photoUrl || null,
                editorialSummary: d?.summary || '',
                duration: formatDuration(Math.max(0, stop.endMin - stop.startMin)),
                cost: costLabel(d?.priceLevel ?? v?.priceLevel),
                tip: [desc.tip, stop.adjustmentNote].filter(Boolean).join(' · '),
                category: humanType(d?.primaryType || v?.primaryType),
                rating: d?.rating || v?.rating || 0,
                totalRatings: d?.totalRatings || v?.totalRatings || 0,
                address: d?.address || v?.address || '',
                openingHours: d?.openingHours || [],
                openingHoursVerified: stop.openingHoursVerified && !stop.hoursConflict,
                ...(stop.adjustmentNote ? { scheduleAdjustmentNote: stop.adjustmentNote } : {}),
                source: verification.status === 'verified' ? 'Google Maps' : 'Google Places (unconfirmed details)',
                transportNote: legText(leg),
                accessibilityNote:
                    d?.wheelchairAccessibleEntrance === true
                        ? 'Wheelchair-accessible entrance'
                        : d?.wheelchairAccessibleEntrance === false
                        ? 'Entrance is not wheelchair accessible'
                        : '',
                bookingUrl: placeUrl({ name: stop.name, placeId, googleMapsUri }),
                ...(v?.wiki ? { wikipediaUrl: v.wiki.wikipediaUrl, wikiDescription: v.wiki.description } : {}),
                lat,
                lng,
                airQuality: (d as any)?.airQuality || null,
                ...(leg
                    ? {
                          transitToNextMinutes: leg.minutes,
                          transitToNextMode: leg.mode,
                          transitToNextKm: leg.distanceKm,
                          ...(leg.polyline ? { routeToNextPolyline: leg.polyline } : {}),
                          ...(leg.transitLines?.length ? { transitLines: leg.transitLines } : {}),
                      }
                    : {}),
            } as FinalActivity;
        });

        const toLink = (p: PlaceSearchResult) => ({
            label: p.name,
            url: placeUrl(p),
            placeId: p.placeId,
            address: p.address,
            rating: p.rating || 0,
            totalRatings: p.totalRatings || 0,
            lat: p.lat,
            lng: p.lng,
        });

        return {
            day: sDay.day,
            date: sDay.date || planDay?.date,
            weekday: sDay.weekday,
            theme: creative.dayThemes?.[dayIdx] || `${neighborhood}, ${destName}`,
            areaFocus: planDay?.city || destName,
            neighborhood,
            neighborhoodDescription: planDay?.neighborhoodDescription || '',
            difficulty: 'medium' as const,
            pace: input.travelStyle === 'relaxed' ? 'easy' : input.travelStyle === 'adventure' ? 'packed' : 'moderate',
            activities,
            ...(expDay?.meals ? { meals: expDay.meals } : {}),
            ...(planDay?.arrival ? { arrival: planDay.arrival } : {}),
            route: { mode, legs: sDay.legs },
            transitBetweenActivities: planDay?.transitNote || '',
            dayResources: {
                whereToEat: (expDay?.restaurants || []).map(toLink),
                experiences: (expDay?.activities || []).map(toLink),
                transportTip: planDay?.transitNote || '',
                ...(expDay?.notes?.length ? { notes: expDay.notes } : {}),
            },
        };
    });

    const currSymbol = input.currency === 'EUR' ? '€' : input.currency === 'GBP' ? '£' : '$';
    const itinerary: FinalItinerary = {
        title: creative.title || `${input.days} Days in ${destName}`,
        overview: creative.overview || `A ${input.days}-day ${input.travelStyle} trip to ${dest?.label || destName}.`,
        bestTimeToVisit: creative.bestTimeToVisit || '',
        whyThisPlan: creative.whyThisPlan?.length ? creative.whyThisPlan : ['Each day stays in one area to keep travel short'],
        travelTips: creative.travelTips || [],
        localCustoms: creative.localCustoms || [],
        safetyAdvice: creative.safetyAdvice || [],
        budgetTips: creative.budgetTips?.length ? creative.budgetTips : budgetCheck.adjustments,
        realityCheck: {
            crowds: { level: 'medium', description: 'Popular sights can be busy at midday; go early where possible.' },
            physical: {
                level: input.travelStyle === 'adventure' ? 'high' : 'medium',
                description: `This ${input.travelStyle} plan involves ${input.travelStyle === 'relaxed' ? 'light' : 'moderate'} walking.`,
            },
            weather: research.weather
                ? Object.entries(research.weather)
                      .slice(0, 3)
                      .map(([dt, w]: [string, any]) => `${dt}: ${w.weather || '—'}, ${w.temp ?? '--'}°C`)
                : ['Check the forecast 48 hours before you go'],
            // Filled in by the verifier with what was actually checked.
            physicsCheck: '',
        },
        days,
        budgetBreakdown: {
            totalEstimate:
                budgetCheck.totalCost > 0
                    ? `${currSymbol}${budgetCheck.totalCost.toFixed(0)}–${currSymbol}${(budgetCheck.totalCost * 1.3).toFixed(0)} per person for ${input.days} days`
                    : `Estimate based on ${input.budget} budget for ${input.days} days`,
            savingTips: creative.budgetTips?.length ? creative.budgetTips : [],
        },
        esgReport: sustainability.report,
        blackboardState: {
            truthPool: pool.slice(0, 40).map((v) => ({
                placeId: v.placeId,
                name: v.name,
                address: v.address,
                lat: v.lat,
                lng: v.lng,
                rating: v.rating,
                totalRatings: v.totalRatings,
                types: v.types,
                primaryType: v.primaryType,
                googleMapsUri: v.googleMapsUri,
                countryCode: v.countryCode,
            })),
            groundingSource: 'Google Places (geofenced) + Wikipedia',
            weather: research.weather,
            currency: research.currency,
            locationCoords: research.locationCoords,
            temporalAuditFixes: schedule.auditFixes,
            spatialDistanceSavedKm: optimizedRoute.intraDayDistanceSavedKm || 0,
            lastVerifiedAt: checkedAt,
        },
    };

    if (flightAnalysis.bestOption) itinerary.flightInfo = { bestOption: flightAnalysis.bestOption, analysis: flightAnalysis.recommendation };
    if (research.hotels.length > 0) itinerary.hotelInfo = research.hotels;
    if (creative._tokens) itinerary._tokens = creative._tokens;

    const finalCheck = FinalItinerarySchema.safeParse(itinerary);
    if (!finalCheck.success) console.warn('[Agent 8: Composer] Final schema issues:', finalCheck.error.issues.slice(0, 5));

    console.log(`[Agent 8: Composer] Done: "${itinerary.title}", ${itinerary.days.length} days.`);
    return itinerary;
}

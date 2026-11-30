/**
 * Agent 2: Strategic Planning
 *
 * The LLM chooses and orders venues, but only from the verified Truth Pool and
 * only by venue ID. Venues are pre-grouped into one geographic area per day
 * (k-means around the destination centre), so a day stays in one part of town.
 * Everything the LLM returns is re-checked deterministically in groundPlan():
 * unknown IDs are replaced from that day's area, duplicates removed, thin days
 * topped up, spread-out days repaired. City and area names come from Google.
 */

import { generateStructuredWithRetry, type UsageContext } from '@/utils/ai-config';
import { Agent2LLMOutputSchema } from '../schemas';
import { resolveTripDayDate } from '@/lib/agents/temporal-scheduler';
import { areaCandidates, assignClustersToDays, clusterVenues, maxSpreadForTransport } from '@/lib/agents/geo-cluster';
import { groundPlan, indexVenues, ungroundedPicks } from '@/lib/agents/plan-grounding';
import type { AgentInput, PlanResult, PoolVenue } from '../types';

export async function planningAgent(input: AgentInput, usage?: UsageContext): Promise<PlanResult> {
    console.log('[Agent 2: Planning] Starting skeleton generation...');

    const dest = input.resolvedDestination;
    if (!dest) return { plan: [], error: 'missing_required_data', details: 'destination was not resolved' };
    if (input.days < 1) return { plan: [], error: 'missing_required_data', details: 'duration_days must be >= 1' };

    const venues: PoolVenue[] = input.discoveredVenues || [];
    if (venues.length === 0) {
        // Never let the LLM invent places when nothing could be verified.
        return {
            plan: [],
            error: 'no_verified_places',
            details: `No verified places were found in ${dest.label}. Try a nearby larger city.`,
        };
    }

    const paceGuide =
        input.travelStyle === 'relaxed'
            ? '2-3 activities/day — long visits, leisurely lunch breaks, no rushing'
            : input.travelStyle === 'adventure'
            ? '4-5 activities/day — packed schedule with tight transitions'
            : '3-4 activities/day — balanced mix of depth and variety';

    const dates = Array.from({ length: input.days }, (_, idx) => resolveTripDayDate(input.startDate, idx));
    const dayCalendarLines = dates.map(({ date, weekday }, idx) => `Day ${idx + 1}: ${weekday}${date ? ` (${date})` : ''}`).join(', ');

    const perDay = input.travelStyle === 'relaxed' ? 3 : input.travelStyle === 'adventure' ? 5 : 4;
    // Never ask for more stops than the pool can supply.
    const minPerDay = Math.max(1, Math.min(perDay - 1, Math.floor(venues.length / input.days)));
    const dayAreas = assignClustersToDays(
        clusterVenues(venues, input.days, 20, { center: dest.center, maxKm: dest.radiusKm }),
        input.days,
        perDay,
    );

    const venueLine = (v: PoolVenue) =>
        `- ${v.vid} – ${v.name} (${(v.primaryType || v.types[0] || 'venue').replace(/_/g, ' ')}${v.rating ? `, ${v.rating}★` : ''})`;
    const venuesContext = dayAreas.length
        ? `VERIFIED VENUES, GROUPED BY AREA. Each day has its own area; keep that day's activities inside it.\n${dayAreas
              .map(
                  (area, i) =>
                      `DAY ${i + 1} AREA (plan ${perDay} activities):\n${areaCandidates(area, venues, perDay + 3)
                          .slice(0, 10)
                          .map((v) => venueLine(v as PoolVenue))
                          .join('\n')}`,
              )
              .join('\n\n')}`
        : `VERIFIED VENUES:\n${venues.slice(0, 45).map(venueLine).join('\n')}`;

    const prompt = `You are a precise travel planner. Build a ${input.days}-day sightseeing skeleton for ${dest.label}.

${venuesContext}

TRAVELLER:
- Destination: ${dest.label}
- Duration: ${input.days} days (${dayCalendarLines})
- Interests: ${input.interests.join(', ') || 'general sightseeing, local culture'}
- Travel style: ${input.travelStyle} (${paceGuide})
- Traveller type: ${input.travelerType}
- Budget: ${input.budget}

RULES:
- Use ONLY venue IDs from the lists above (e.g. "V12"). Never write a place that is not listed.
- Each venue may appear only once in the whole trip.
- Keep each day inside its own area; order the day's activities in a sensible visiting order.
- Return exactly ${input.days} day objects numbered 1 to ${input.days}.
- Do not include restaurants or meals; they are planned separately.

Return ONLY this JSON:
{
  "plan": [
    {
      "day": 1,
      "city": "${dest.name}",
      "neighborhood": "Area name",
      "neighborhoodDescription": "One sentence on why this area suits this day",
      "activities": ["V3", "V7", "V1"],
      "transitNote": "How to get around this area"
    }
  ],
  "researchPlan": []
}`;

    const idx = indexVenues(venues);

    // Deterministic plan from the verified areas: used when the LLM cannot produce a valid plan,
    // so a trip never fails (or falls back to invented places) because of the model.
    const fallbackPlan = () =>
        Array.from({ length: input.days }, (_, i) => ({
            day: i + 1,
            city: dest.name,
            neighborhood: '',
            neighborhoodDescription: '',
            activities: dayAreas[i] ? areaCandidates(dayAreas[i], venues, perDay).slice(0, perDay).map((v) => (v as PoolVenue).vid) : [],
            transitNote: '',
        }));

    try {
        let llmPlan: { day: number; city?: string; neighborhood?: string; neighborhoodDescription?: string; activities: string[]; transitNote?: string }[];
        let researchPlan: string[] = [];
        let tokens: any;
        let usedFallback = false;
        try {
            const result = await generateStructuredWithRetry(prompt, Agent2LLMOutputSchema, {
                role: 'planner',
                maxRetries: 2,
                usage,
                customValidator: (data) => {
                    if (data.plan.length !== input.days) {
                        return `Expected exactly ${input.days} days in "plan", but received ${data.plan.length}.`;
                    }
                    const thin = data.plan.filter((d) => d.activities.length < minPerDay);
                    if (thin.length) {
                        return `${thin.map((d) => `Day ${d.day} has only ${d.activities.length} activities`).join('; ')}. Plan ${perDay} activities per day (at least ${minPerDay}) from that day's area.`;
                    }
                    const unknown = ungroundedPicks(data.plan, idx);
                    const total = data.plan.reduce((s, d) => s + d.activities.length, 0);
                    if (unknown.length > Math.max(1, Math.floor(total * 0.15))) {
                        return `These are not venue IDs from the lists: ${unknown.slice(0, 5).join(', ')}. Use only IDs like "V12" from the lists.`;
                    }
                    return null;
                },
            });
            llmPlan = result.data.plan;
            researchPlan = result.data.researchPlan || [];
            tokens = { ...result.usage, model: result.model };
        } catch (err: any) {
            console.warn('[Agent 2: Planning] LLM plan not usable; using the verified-area plan:', err.message);
            llmPlan = fallbackPlan();
            usedFallback = true;
        }

        const { plan, stats } = groundPlan({
            llmPlan,
            venues,
            dayAreas,
            destination: dest,
            minPerDay,
            maxSpreadKm: maxSpreadForTransport(input.transport),
            dates: dates.map((d) => d.date),
        });

        const fixes = [
            stats.replacedUnknown && `${stats.replacedUnknown} unknown pick(s) replaced`,
            stats.removedDuplicates && `${stats.removedDuplicates} duplicate(s) removed`,
            stats.toppedUp && `${stats.toppedUp} stop(s) added to thin days`,
            stats.repairedDays && `${stats.repairedDays} day(s) tightened (${stats.replacedFarStops} far stop(s) swapped)`,
        ].filter(Boolean);
        if (fixes.length) console.log('[Agent 2: Planning] Grounding fixes:', fixes.join('; '));

        const areas = new Set(dayAreas.map((a) => a.id)).size;
        if (usedFallback) fixes.unshift('day order built from verified areas');
        return {
            plan,
            researchPlan,
            details: `Planned ${plan.length} days from ${venues.length} verified places in ${dest.label}${areas ? ` across ${areas} areas` : ''}${
                fixes.length ? `; ${fixes.join('; ')}` : ''
            }.`,
            _tokens: tokens,
        };
    } catch (error: any) {
        console.error('[Agent 2: Planning] Error:', error);
        return { plan: [], error: 'llm_failure', details: error.message };
    }
}

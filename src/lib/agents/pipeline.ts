import {
    discoveryAgent,
    planningAgent,
    researchAgent,
    financialAnalysisAgent,
    localExperienceAgent,
    routeOptimizationAgent,
    sustainabilityAgent,
    finalComposerAgent,
} from '@/app/api/agent-itinerary/agents';
import { PlanResultSchema, ResearchResultSchema } from '@/app/api/agent-itinerary/schemas';
import type {
    AgentInput,
    AgentLog,
    DiscoveryResult,
    PlanResult,
    FinalItinerary,
    ResearchResult,
    FlightAnalysis,
    BudgetResult,
    OptimizedRoute,
    SustainabilityResult,
} from '@/app/api/agent-itinerary/types';
import { logPipelineRun, type UsageContext } from '@/utils/ai-config';
import { randomUUID } from 'node:crypto';
import { resolveTripDestination } from '@/lib/geo/destination-api';
import { scheduleTrip } from '@/app/api/agent-itinerary/agents/schedule';
import { planBaseCities, type BaseCity } from '@/lib/agents/base-cities';
import { discoverAndPlanCities } from '@/lib/agents/multi-city';
import { verifyItinerary } from '@/lib/agents/verifier';
import { computeDayRoute } from '@/app/api/agent-itinerary/tools';

export interface PipelineResult {
    itinerary: FinalItinerary;
    research: ResearchResult;
    flightAnalysis: FlightAnalysis;
    budgetCheck: BudgetResult;
    optimizedRoute: OptimizedRoute;
    sustainability: SustainabilityResult;
    agentLogs: AgentLog[];
    totalMs: number;
}

/** Caller provides this context for logging; userId can be null for guests. */
export interface PipelineContext {
    userId?: string | null;
    onSkeleton?: (plan: any) => void;
    /** Prefix for ai_usage_logs.feature_type, e.g. 'eval:' or 'seo:'. Real user runs leave it empty. */
    featurePrefix?: string;
    /** Groups the run's LLM calls in ai_usage_logs. Generated when omitted. */
    requestId?: string;
}

export async function executeItineraryPipeline(
    input: AgentInput,
    onLog?: (log: AgentLog) => void,
    ctx?: PipelineContext
): Promise<PipelineResult> {
    const agentLogs: AgentLog[] = [];
    const pipelineStart = Date.now();
    const requestId = ctx?.requestId ?? randomUUID();
    const usageFor = (feature: string): UsageContext => ({
        userId: ctx?.userId ?? null,
        feature: `${ctx?.featurePrefix ?? ''}${feature}`,
        requestId,
        requestData: { destination: input.destination, days: input.days },
    });

    const streamLog = (agent: string, startMs: number, status: AgentLog['status'], details?: string) => {
        const log: AgentLog = {
            agent,
            durationMs: Date.now() - startMs,
            status,
            details,
            timestamp: new Date().toISOString(),
        };
        if (status !== 'running') {
            agentLogs.push(log);
        }
        if (onLog) onLog(log);
    };

    // Agent 0: Destination resolver — pin the trip to one exact place and boundary.
    let t = Date.now();
    if (!input.resolvedDestination) {
        streamLog('Agent 0: Destination', t, 'running', `Locating ${input.destination}...`);
        // Non-interactive callers (jobs, guides, evals) take the most prominent match.
        const outcome = await resolveTripDestination({
            destination: input.destination,
            destinationPlaceId: input.destinationPlaceId,
        });
        if (outcome.status !== 'resolved') {
            streamLog('Agent 0: Destination', t, 'error', `Could not find "${input.destination}".`);
            throw new Error(`We couldn't find "${input.destination}". Please pick a destination from the suggestions.`);
        }
        input.resolvedDestination = outcome.destination;
    }
    const dest = input.resolvedDestination;
    streamLog(
        'Agent 0: Destination',
        t,
        'success',
        `Planning inside ${dest.label} (${dest.kind}, ${dest.radiusKm} km boundary).`
    );

    // Agent 0b: base cities for a country / region ("7 days in Japan" → Tokyo, Kyoto, Osaka)
    let cities: BaseCity[] | null = null;
    if (dest.kind !== 'city') {
        t = Date.now();
        streamLog('Agent 0b: Base cities', t, 'running', `Choosing verified base cities in ${dest.label}...`);
        cities = await planBaseCities({ region: dest, days: input.days, interests: input.interests, usage: usageFor('itinerary-base-cities') });
        streamLog(
            'Agent 0b: Base cities',
            t,
            cities ? 'success' : 'warning',
            cities
                ? cities.map((c) => `${c.destination.name} (${c.days} day${c.days > 1 ? 's' : ''})`).join(' → ')
                : `No verified base cities found; planning ${dest.label} as one area.`
        );
        // A single base city: plan the whole trip inside that city's boundary.
        if (cities?.length === 1) {
            input.resolvedDestination = cities[0].destination;
            cities = null;
        }
    }
    const planArea = input.resolvedDestination;

    let discovery: DiscoveryResult;
    let plan: PlanResult;
    if (cities && cities.length > 1) {
        // Agents 1 + 2 per base city, each inside its own boundary.
        t = Date.now();
        streamLog('Agent 1: Discovery', t, 'running', `Searching verified places in ${cities.map((c) => c.destination.name).join(', ')}...`);
        streamLog('Agent 2: Planning', t, 'running', `Planning ${input.days} days across ${cities.length} cities...`);
        const joined = await discoverAndPlanCities({ input, cities, usage: usageFor('itinerary-plan') });
        discovery = joined.discovery;
        plan = joined.plan;
        input.discoveredVenues = discovery.venues;
        streamLog('Agent 1: Discovery', t, 'success', joined.perCity.map((c) => `${c.city.destination.name}: ${c.venues} verified places`).join('; '));
        streamLog('Agent 2: Planning', t, 'success', plan.details);
    } else {
        // Agent 1: Discovery (Grounding First, geofenced)
        t = Date.now();
        streamLog('Agent 1: Discovery', t, 'running', `Searching verified places in ${planArea.label}...`);
        discovery = await discoveryAgent(input);
        input.discoveredVenues = discovery.venues;
        const rejectedTotal = Object.values(discovery.rejected || {}).reduce((s, n) => s + n, 0);
        streamLog(
            'Agent 1: Discovery',
            t,
            discovery.venues.length > 0 ? 'success' : 'error',
            `Found ${discovery.venues.length} verified places in ${planArea.label}` +
                (rejectedTotal ? `; filtered out ${rejectedTotal} (${Object.entries(discovery.rejected).map(([k, n]) => `${k.replace(/_/g, ' ')}: ${n}`).join(', ')}).` : '.')
        );

        // Agent 2: Planning (venue IDs only, one area per day)
        t = Date.now();
        streamLog('Agent 2: Planning', t, 'running', `Planning ${input.days} days, one area per day...`);
        plan = await planningAgent(input, usageFor('itinerary-plan'));
        const planValidation = PlanResultSchema.safeParse(plan);
        streamLog('Agent 2: Planning', t, plan.error || !planValidation.success ? 'error' : 'success', plan.details);
        if (plan.error) throw new Error(plan.details || 'Strategic planning failed');
    }
    // Region trips are checked against the whole region (each city already checked against its own boundary).
    input.resolvedDestination = cities && cities.length > 1 ? dest : planArea;
    const tripArea = input.resolvedDestination;

    // Emit instant skeleton preview so UI can display days/neighborhoods while enrichment runs
    if (ctx?.onSkeleton) {
        ctx.onSkeleton(plan);
    }

    // Agent 3: Research (verified details by place ID for every stop, weather, flights, hotels)
    t = Date.now();
    streamLog('Agent 3: Research', t, 'running', 'Checking every stop on Google: hours, status, photos...');
    const research = await researchAgent(plan, input);
    const researchValidation = ResearchResultSchema.safeParse(research);
    streamLog(
        'Agent 3: Research',
        t,
        research.error ? 'error' : researchValidation.success ? 'success' : 'warning',
        research.details
    );

    // Agent 4: Logic Checker & Financial Analysis (Budget + Flights + Opening Hours Audit)
    t = Date.now();
    const { flightAnalysis, budgetCheck, logicAudit } = financialAnalysisAgent(
        research.flights,
        research.hotels,
        input.budget,
        input.days,
        plan,
        input.customBudget,
        input.currency,
        research.placeDetails,
        input.startDate
    );
    streamLog(
        'Agent 4: Logic Checker',
        t,
        logicAudit.isValid && logicAudit.warnings.length === 0 ? 'success' : 'warning',
        logicAudit.isValid
            ? logicAudit.warnings.length > 0
                ? `Audit passed with ${logicAudit.warnings.length} temporal warning(s) queued for auto-heal.`
                : 'Financial & temporal audit passed.'
            : `Audit issues: ${logicAudit.issues.join(', ')}`
    );

    // Agent 6: Logistics (Inter-city backtrack removal + Intra-day GPS 2-Opt route sorting)
    t = Date.now();
    const optimizedRoute = routeOptimizationAgent(plan, research.placeDetails, discovery.venues);
    streamLog(
        'Agent 6: Logistics',
        t,
        'success',
        `Saved ${optimizedRoute.intraDayDistanceSavedKm ?? 0} km intra-day walking (${optimizedRoute.removedBacktracks} backtracks removed).`
    );

    // Schedule: closed-day fixes, real visit lengths, lunch break, opening hours
    t = Date.now();
    const schedule = await scheduleTrip({ input, plan, research });

    // Agent 5: Meals next to each day's stops (needs the schedule for lunch/dinner times)
    t = Date.now();
    streamLog('Agent 5: Meals', t, 'running', "Finding verified restaurants next to each day's stops...");
    const experienceResult = await localExperienceAgent(schedule, input, research);
    streamLog('Agent 5: Meals', t, experienceResult.error ? 'warning' : 'success', experienceResult.details || `Planned meals for ${experienceResult.experiences.length} days.`);

    // Agent 7: Sustainability
    t = Date.now();
    const sustainability = await sustainabilityAgent(input, research, optimizedRoute);
    streamLog(
        'Agent 7: Sustainability',
        t,
        'success',
        `ESG Grade ${sustainability.report.grade} (${sustainability.report.total_co2_kg} kg CO2).`
    );

    // Agent 8: Global Composer (Temporal schedule reconciliation + Zod narrative assembly)
    t = Date.now();
    streamLog('Agent 8: Composer', t, 'running', 'Synthesizing final narrative, insider tips & transit routes...');
    const itinerary = await finalComposerAgent({
        input,
        plan,
        research,
        schedule,
        experiences: experienceResult,
        flightAnalysis,
        budgetCheck,
        optimizedRoute,
        sustainability,
    }, usageFor('itinerary-compose'));
    if (itinerary.blackboardState) {
        itinerary.blackboardState.groundingSource = discovery.source;
        itinerary.blackboardState.destination = {
            placeId: tripArea.placeId,
            name: tripArea.name,
            label: tripArea.label,
            kind: tripArea.kind,
            countryCode: tripArea.countryCode,
            center: tripArea.center,
            viewport: tripArea.viewport,
            radiusKm: tripArea.radiusKm,
        };
        itinerary.blackboardState.rejectedPlaces = discovery.rejected;
    }

    streamLog('Agent 8: Composer', t, 'success', `Assembled "${itinerary.title}".`);

    // Agent 9: Verifier — re-check every stop and meal; repair or drop failures.
    t = Date.now();
    const report = verifyItinerary(itinerary, { fence: tripArea, transport: input.transport, pool: discovery.venues });
    // Stops the verifier replaced need their travel legs (times + route lines) again.
    await Promise.all(
        itinerary.days.map(async (day) => {
            const legs = day.route?.legs || [];
            const acts = day.activities;
            if (!day.route || !legs.some((l) => !l) || acts.some((a) => typeof a.lat !== 'number' || !a.placeId)) return;
            const fresh = await computeDayRoute(acts.map((a) => ({ placeId: a.placeId!, lat: a.lat!, lng: a.lng! })), day.route.mode).catch(() => []);
            if (fresh.length !== legs.length) return;
            day.route.legs = legs.map((l, i) => l ?? fresh[i]);
            day.route.legs.forEach((l, i) => {
                if (!l) return;
                Object.assign(acts[i], { transitToNextMinutes: l.minutes, transitToNextMode: l.mode, transitToNextKm: l.distanceKm, routeToNextPolyline: l.polyline });
            });
        })
    );
    report.routeLegsWithTimes = itinerary.days.reduce((n, d) => n + (d.route?.legs || []).filter(Boolean).length, 0);
    const fixed = report.replaced.length + report.dropped.length;
    streamLog(
        'Agent 9: Verifier',
        t,
        report.wrongCountryStops || report.outOfAreaStops ? 'warning' : 'success',
        `${report.verifiedStops}/${report.stops} stops verified inside ${tripArea.label}` +
            (report.meals ? `, ${report.meals} meals` : '') +
            (fixed ? `; ${fixed} fixed by the final check.` : '.')
    );

    const totalMs = Date.now() - pipelineStart;

    const models = [plan._tokens?.model, itinerary._tokens?.model].filter(Boolean);
    const totalInputTokens = (plan._tokens?.inputTokens ?? 0) + (itinerary._tokens?.inputTokens ?? 0);
    const totalOutputTokens = (plan._tokens?.outputTokens ?? 0) + (itinerary._tokens?.outputTokens ?? 0);
    itinerary._tokens = {
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        totalTokens: totalInputTokens + totalOutputTokens,
    };

    // Persist pipeline run for benchmarking / thesis evidence (fire-and-forget)
    const activeModel = models.length ? Array.from(new Set(models)).join(' + ') : 'unknown';
    logPipelineRun({
        userId: ctx?.userId ?? null,
        destination: tripArea.label,
        days: input.days,
        budget: input.budget,
        travelStyle: input.travelStyle,
        totalMs,
        success: true,
        agentLogs,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        model: activeModel,
    }).catch(() => {});

    return {
        itinerary,
        research,
        flightAnalysis,
        budgetCheck,
        optimizedRoute,
        sustainability,
        agentLogs,
        totalMs,
    };
}

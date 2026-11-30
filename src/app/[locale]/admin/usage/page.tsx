'use client';

import { useState } from 'react';
import { Cpu, DollarSign, Activity, AlertTriangle, Map as MapIcon, PiggyBank } from 'lucide-react';
import {
    PeriodPicker, StatCard, Panel, RankTable, StackedDailyBars, ErrorNote, useReport,
    fmtInt, fmtCompact, fmtUsd, fmtPct, type PeriodValue,
} from '@/components/admin/dashboard-ui';

type Row = Record<string, any>;
interface UsageReport {
    ai: {
        summary: {
            requests: number; inputTokens: number; outputTokens: number; totalTokens: number; cost: number;
            failures: number; fallbacks: number; avgLatencyMs: number;
            itineraryRuns: number; avgCostPerItinerary: number; avgTokensPerItinerary: number;
        };
        dailyByModel: Row[]; byFeature: Row[]; byModel: Row[]; topUsers: Row[];
        guest: { requests: number; tokens: number; cost: number };
        recent: Row[];
    };
    api: {
        summary: { calls: number; billable: number; cacheHits: number; cost: number; saved: number; errors: number };
        daily: Row[]; byEndpoint: Row[];
    };
}

export default function AdminUsagePage() {
    const [period, setPeriod] = useState<PeriodValue>({ period: '30d' });
    const { data, error, loading } = useReport<UsageReport>('/api/admin/usage', period);
    const ai = data?.ai.summary;
    const api = data?.api.summary;
    const hitRate = api && api.calls ? (100 * api.cacheHits) / api.calls : 0;

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
                <div>
                    <h1 className="text-3xl font-bold tracking-tight">Usage &amp; Costs</h1>
                    <p className="mt-2 text-muted-foreground">AI tokens per call and paid API calls, priced at list rates.</p>
                </div>
                <PeriodPicker value={period} onChange={setPeriod} />
            </div>

            {error && <ErrorNote message={error} />}
            {loading && !data && <p className="text-sm text-muted-foreground">Loading…</p>}

            {ai && api && (
                <div className={`space-y-6 ${loading ? 'opacity-60' : ''}`}>
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
                        <StatCard label="Total estimated cost" value={fmtUsd(ai.cost + api.cost)} icon={<DollarSign className="h-4 w-4 text-muted-foreground" />}
                            hint={`AI ${fmtUsd(ai.cost)} · APIs ${fmtUsd(api.cost)}`} />
                        <StatCard label="AI tokens" value={fmtCompact(ai.totalTokens)} icon={<Cpu className="h-4 w-4 text-muted-foreground" />}
                            hint={`${fmtCompact(ai.inputTokens)} in · ${fmtCompact(ai.outputTokens)} out`} />
                        <StatCard label="AI calls" value={fmtInt(ai.requests)} icon={<Activity className="h-4 w-4 text-muted-foreground" />}
                            hint={`avg ${(ai.avgLatencyMs / 1000).toFixed(1)}s`} />
                        <StatCard label="Cost per itinerary" value={fmtUsd(ai.avgCostPerItinerary)}
                            hint={`${fmtInt(ai.itineraryRuns)} runs · ${fmtCompact(ai.avgTokensPerItinerary)} tokens each (AI only)`} />
                        <StatCard label="Failed / fallback" value={`${fmtInt(ai.failures)} / ${fmtInt(ai.fallbacks)}`}
                            icon={<AlertTriangle className="h-4 w-4 text-muted-foreground" />}
                            hint={ai.requests ? `${fmtPct((100 * ai.failures) / ai.requests)} failed · OpenRouter → Gemini` : undefined} />
                        <StatCard label="Saved by cache" value={fmtUsd(api.saved)} icon={<PiggyBank className="h-4 w-4 text-muted-foreground" />}
                            hint={`${fmtPct(hitRate)} of ${fmtInt(api.calls)} API lookups`} />
                    </div>

                    <Panel title="AI cost per day, by model">
                        <StackedDailyBars rows={data!.ai.dailyByModel} categoryKey="model" valueKey="cost" format={fmtUsd} />
                    </Panel>

                    <div className="grid gap-6 lg:grid-cols-2">
                        <Panel title="By feature">
                            <RankTable rows={data!.ai.byFeature} barKey="cost" columns={[
                                { key: 'key', label: 'Feature' },
                                { key: 'requests', label: 'Calls', render: (r) => fmtInt(r.requests) },
                                { key: 'input_tokens', label: 'In', render: (r) => fmtCompact(r.input_tokens) },
                                { key: 'output_tokens', label: 'Out', render: (r) => fmtCompact(r.output_tokens) },
                                { key: 'cost', label: 'Cost', render: (r) => fmtUsd(r.cost) },
                            ]} />
                        </Panel>
                        <Panel title="By model">
                            <RankTable rows={data!.ai.byModel} barKey="cost" columns={[
                                { key: 'key', label: 'Model', render: (r) => `${r.key} (${r.provider})` },
                                { key: 'requests', label: 'Calls', render: (r) => fmtInt(r.requests) },
                                { key: 'avg_latency_ms', label: 'Avg. time', render: (r) => `${(r.avg_latency_ms / 1000).toFixed(1)}s` },
                                { key: 'cost', label: 'Cost', render: (r) => fmtUsd(r.cost) },
                            ]} />
                        </Panel>
                        <Panel title="Top users by AI cost"
                            action={<span className="text-xs text-muted-foreground">Guests: {fmtInt(data!.ai.guest.requests)} calls · {fmtUsd(data!.ai.guest.cost)}</span>}>
                            <RankTable rows={data!.ai.topUsers} barKey="cost" columns={[
                                { key: 'email', label: 'User', render: (r) => r.email || `${String(r.user_id).slice(0, 8)}…` },
                                { key: 'requests', label: 'Calls', render: (r) => fmtInt(r.requests) },
                                { key: 'tokens', label: 'Tokens', render: (r) => fmtCompact(r.tokens) },
                                { key: 'cost', label: 'Cost', render: (r) => fmtUsd(r.cost) },
                            ]} />
                        </Panel>
                        <Panel title="Paid APIs (Google Maps, flights, voice)" action={<MapIcon className="h-4 w-4 text-muted-foreground" />}>
                            <RankTable rows={data!.api.byEndpoint} barKey="calls" empty="No paid API calls logged yet." columns={[
                                { key: 'endpoint', label: 'Endpoint', render: (r) => `${r.provider} · ${r.endpoint}` },
                                { key: 'billable', label: 'Billed', render: (r) => fmtInt(r.billable) },
                                { key: 'hit_rate', label: 'Cache hits', render: (r) => fmtPct(r.hit_rate) },
                                { key: 'cost', label: 'Cost', render: (r) => fmtUsd(r.cost) },
                                { key: 'saved', label: 'Saved', render: (r) => fmtUsd(r.saved) },
                            ]} />
                        </Panel>
                    </div>

                    <Panel title="Paid API cost per day, by provider">
                        <StackedDailyBars rows={data!.api.daily} categoryKey="provider" valueKey="cost" format={fmtUsd} />
                    </Panel>

                    <Panel title="Recent AI calls">
                        <div className="overflow-x-auto">
                            <RankTable rows={data!.ai.recent} limit={15} columns={[
                                { key: 'created_at', label: 'Time', render: (r) => new Date(r.created_at).toLocaleString() },
                                { key: 'feature', label: 'Feature', align: 'left' },
                                { key: 'model', label: 'Model', align: 'left' },
                                { key: 'input_tokens', label: 'In', render: (r) => fmtInt(r.input_tokens) },
                                { key: 'output_tokens', label: 'Out', render: (r) => fmtInt(r.output_tokens) },
                                { key: 'cost', label: 'Cost', render: (r) => fmtUsd(r.cost) },
                                { key: 'success', label: 'Status', render: (r) => (r.success ? (r.fell_back ? 'ok (fallback)' : 'ok') : 'failed') },
                                { key: 'user_id', label: 'User', render: (r) => r.user_id ?? 'guest' },
                            ]} />
                        </div>
                    </Panel>
                </div>
            )}
        </div>
    );
}

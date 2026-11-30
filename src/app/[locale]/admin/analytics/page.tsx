'use client';

import { useState } from 'react';
import { Users, Eye, MousePointerClick, Timer, Radio, LogIn } from 'lucide-react';
import {
    PeriodPicker, StatCard, Panel, RankTable, TrendChart, ErrorNote, useReport,
    fmtInt, fmtPct, fmtDuration, countryLabel, type PeriodValue,
} from '@/components/admin/dashboard-ui';

type Row = Record<string, any>;
interface AnalyticsReport {
    summary: {
        pageviews: number; visitors: number; sessions: number; bounceRate: number;
        avgDurationMs: number; signedInViews: number; liveVisitors: number;
    };
    daily: { date: string; pageviews: number; visitors: number }[];
    pages: Row[]; entryPages: Row[]; referrers: Row[]; campaigns: Row[];
    countries: Row[]; cities: Row[]; devices: Row[]; browsers: Row[]; os: Row[]; locales: Row[];
    events: Row[];
}

const EVENT_LABELS: Record<string, string> = {
    signup: 'Sign-ups',
    login: 'Logins',
    itinerary_generated: 'Itineraries generated',
    checkout_started: 'Checkouts started',
    payment_completed: 'Payments completed',
};

const vv = [
    { key: 'visitors', label: 'Visitors' },
    { key: 'views', label: 'Views' },
];

export default function AdminAnalyticsPage() {
    const [period, setPeriod] = useState<PeriodValue>({ period: '30d' });
    const [country, setCountry] = useState<string | null>(null);
    const { data, error, loading } = useReport<AnalyticsReport>('/api/admin/analytics', period);
    const s = data?.summary;

    const cities = (data?.cities ?? []).filter((c) => !country || c.country === country);

    return (
        <div className="space-y-6">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
                <div>
                    <h1 className="text-3xl font-bold tracking-tight">Visitor Analytics</h1>
                    <p className="mt-2 text-muted-foreground">
                        First-party, cookieless. Stored in your own database. Visitors are counted per day.
                    </p>
                </div>
                <PeriodPicker value={period} onChange={setPeriod} />
            </div>

            {error && <ErrorNote message={error} />}
            {loading && !data && <p className="text-sm text-muted-foreground">Loading…</p>}

            {s && (
                <div className={`space-y-6 ${loading ? 'opacity-60' : ''}`}>
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
                        <StatCard label="Visitors" value={fmtInt(s.visitors)} icon={<Users className="h-4 w-4 text-muted-foreground" />} hint="Unique per day" />
                        <StatCard label="Page views" value={fmtInt(s.pageviews)} icon={<Eye className="h-4 w-4 text-muted-foreground" />}
                            hint={s.visitors ? `${(s.pageviews / s.visitors).toFixed(1)} per visitor` : undefined} />
                        <StatCard label="Sessions" value={fmtInt(s.sessions)} icon={<MousePointerClick className="h-4 w-4 text-muted-foreground" />} hint="30 min inactivity ends one" />
                        <StatCard label="Bounce rate" value={fmtPct(s.bounceRate)} hint="Single-page sessions" />
                        <StatCard label="Avg. time on page" value={fmtDuration(s.avgDurationMs)} icon={<Timer className="h-4 w-4 text-muted-foreground" />} hint="Visible time only" />
                        <StatCard label="Live now" value={fmtInt(s.liveVisitors)} icon={<Radio className="h-4 w-4 text-[#0ca30c]" />} hint="Last 5 minutes" />
                    </div>

                    <Panel title="Visitors and page views per day">
                        <TrendChart
                            data={data!.daily}
                            series={[{ key: 'visitors', label: 'Visitors' }, { key: 'pageviews', label: 'Page views' }]}
                        />
                    </Panel>

                    <div className="grid gap-6 lg:grid-cols-2">
                        <Panel title="Top pages">
                            <RankTable rows={data!.pages} barKey="views" columns={[
                                { key: 'key', label: 'Page' },
                                { key: 'visitors', label: 'Visitors', render: (r) => fmtInt(r.visitors) },
                                { key: 'views', label: 'Views', render: (r) => fmtInt(r.views) },
                                { key: 'avg_ms', label: 'Avg. time', render: (r) => fmtDuration(r.avg_ms) },
                            ]} />
                        </Panel>
                        <Panel title="Entry pages">
                            <RankTable rows={data!.entryPages} barKey="sessions" columns={[
                                { key: 'key', label: 'Landing page' },
                                { key: 'sessions', label: 'Sessions', render: (r) => fmtInt(r.sessions) },
                                { key: 'bounce_rate', label: 'Bounce', render: (r) => fmtPct(r.bounce_rate) },
                            ]} />
                        </Panel>

                        <Panel title="Where visitors come from">
                            <RankTable rows={data!.referrers} barKey="visitors" columns={[
                                { key: 'key', label: 'Referrer' },
                                ...vv.map((c) => ({ ...c, render: (r: Row) => fmtInt(r[c.key]) })),
                            ]} />
                        </Panel>
                        <Panel title="Campaigns (UTM)">
                            <RankTable rows={data!.campaigns} barKey="visitors" empty="No UTM-tagged visits yet. Add ?utm_source=… to links you share."
                                columns={[
                                    { key: 'source', label: 'Source / medium / campaign', render: (r) => [r.source, r.medium, r.campaign].filter(Boolean).join(' / ') || '—' },
                                    ...vv.map((c) => ({ ...c, render: (r: Row) => fmtInt(r[c.key]) })),
                                ]} />
                        </Panel>

                        <Panel title="Countries" action={country && (
                            <button type="button" onClick={() => setCountry(null)} className="text-xs text-muted-foreground hover:text-foreground">Clear filter</button>
                        )}>
                            <RankTable rows={data!.countries} barKey="visitors" onRowClick={(r) => setCountry(r.key === country ? null : r.key)}
                                columns={[
                                    { key: 'key', label: 'Country (click for cities)', render: (r) => `${countryLabel(r.key)}${r.key === country ? ' ✓' : ''}` },
                                    ...vv.map((c) => ({ ...c, render: (r: Row) => fmtInt(r[c.key]) })),
                                ]} />
                        </Panel>
                        <Panel title={country ? `Cities in ${countryLabel(country)}` : 'Cities'}>
                            <RankTable rows={cities} barKey="visitors" empty="No city data (shown after deploy; local requests have no location)."
                                columns={[
                                    { key: 'key', label: 'City', render: (r) => (country ? r.key : `${r.key}, ${r.country}`) },
                                    ...vv.map((c) => ({ ...c, render: (r: Row) => fmtInt(r[c.key]) })),
                                ]} />
                        </Panel>
                    </div>

                    <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-4">
                        {([
                            ['Devices', data!.devices],
                            ['Browsers', data!.browsers],
                            ['Operating systems', data!.os],
                            ['Languages', data!.locales],
                        ] as const).map(([title, rows]) => (
                            <Panel key={title} title={title}>
                                <RankTable rows={rows as Row[]} barKey="visitors" limit={6} columns={[
                                    { key: 'key', label: title.replace(/s$/, ''), render: (r) => String(r.key) },
                                    { key: 'visitors', label: 'Visitors', render: (r) => fmtInt(r.visitors) },
                                    { key: 'share', label: 'Share', render: (r) => fmtPct(s.visitors ? (100 * r.visitors) / s.visitors : 0) },
                                ]} />
                            </Panel>
                        ))}
                    </div>

                    <Panel title="Conversions" action={<span className="flex items-center gap-1 text-xs text-muted-foreground"><LogIn className="h-3 w-3" />{fmtInt(s.signedInViews)} signed-in views</span>}>
                        <RankTable rows={data!.events} barKey="count" empty="No conversion events yet." columns={[
                            { key: 'key', label: 'Event', render: (r) => EVENT_LABELS[r.key] ?? r.key },
                            { key: 'count', label: 'Count', render: (r) => fmtInt(r.count) },
                            { key: 'uniques', label: 'Unique', render: (r) => fmtInt(r.uniques) },
                            { key: 'rate', label: 'Per 100 visitors', render: (r) => (s.visitors ? ((100 * r.uniques) / s.visitors).toFixed(1) : '—') },
                        ]} />
                    </Panel>
                </div>
            )}
        </div>
    );
}

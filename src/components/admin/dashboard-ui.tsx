'use client';

/**
 * Shared building blocks for the admin analytics + usage dashboards.
 * Colours: the dataviz reference categorical palette, dark steps (validated on #121317).
 */
import { useEffect, useState, type ReactNode } from 'react';
import {
    ResponsiveContainer, LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from 'recharts';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export const SERIES = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'];
export const OTHER_COLOR = '#6b6a66';

const GRID = 'hsl(228 7% 18%)';
const AXIS = 'hsl(37 6% 56%)';

// ─── Formatting ───────────────────────────────────────────────────────────────

export const fmtInt = (n: number | null | undefined) => (n ?? 0).toLocaleString('en-US');
export const fmtCompact = (n: number | null | undefined) =>
    Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n ?? 0);
export function fmtUsd(n: number | null | undefined) {
    const v = Number(n ?? 0);
    if (v === 0) return '$0';
    if (Math.abs(v) < 0.01) return `$${v.toFixed(4)}`;
    if (Math.abs(v) < 100) return `$${v.toFixed(2)}`;
    return `$${Math.round(v).toLocaleString('en-US')}`;
}
export function fmtDuration(ms: number | null | undefined) {
    const s = Math.round((ms ?? 0) / 1000);
    if (s < 60) return `${s}s`;
    return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}
export const fmtPct = (n: number | null | undefined) => `${Number(n ?? 0).toFixed(1)}%`;

const regionNames = typeof Intl !== 'undefined' && 'DisplayNames' in Intl
    ? new Intl.DisplayNames(['en'], { type: 'region' })
    : null;
export function countryLabel(code: string | null | undefined) {
    if (!code || code === '??' || code.length !== 2) return 'Unknown';
    const flag = String.fromCodePoint(...code.toUpperCase().split('').map((c) => 0x1f1a5 + c.charCodeAt(0)));
    let name = code;
    try { name = regionNames?.of(code.toUpperCase()) ?? code; } catch { /* keep code */ }
    return `${flag} ${name}`;
}

// ─── Period picker ────────────────────────────────────────────────────────────

export type PeriodValue = { period: string; from?: string; to?: string };

export function periodQuery(p: PeriodValue) {
    return p.period === 'custom' && p.from ? `from=${p.from}${p.to ? `&to=${p.to}` : ''}` : `period=${p.period}`;
}

const PERIODS = [
    { key: 'today', label: 'Today' },
    { key: '7d', label: '7 days' },
    { key: '30d', label: '30 days' },
    { key: '90d', label: '90 days' },
    { key: 'all', label: 'All time' },
];

export function PeriodPicker({ value, onChange }: { value: PeriodValue; onChange: (v: PeriodValue) => void }) {
    const [from, setFrom] = useState(value.from ?? '');
    const [to, setTo] = useState(value.to ?? '');
    const btn = (active: boolean) =>
        `px-3 py-1.5 text-sm rounded-md transition-colors ${active ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'}`;
    return (
        <div className="flex flex-wrap items-center gap-2">
            {PERIODS.map((p) => (
                <button key={p.key} type="button" onClick={() => onChange({ period: p.key })} className={btn(value.period === p.key)}>
                    {p.label}
                </button>
            ))}
            <div className="flex items-center gap-1 text-sm">
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)}
                    className="rounded-md bg-muted px-2 py-1 text-sm" aria-label="From date" />
                <span className="text-muted-foreground">–</span>
                <input type="date" value={to} onChange={(e) => setTo(e.target.value)}
                    className="rounded-md bg-muted px-2 py-1 text-sm" aria-label="To date" />
                <button type="button" disabled={!from} onClick={() => onChange({ period: 'custom', from, to: to || undefined })}
                    className={`${btn(value.period === 'custom')} disabled:opacity-40`}>
                    Apply
                </button>
            </div>
        </div>
    );
}

// ─── Cards ────────────────────────────────────────────────────────────────────

export function StatCard({ label, value, hint, icon }: { label: string; value: ReactNode; hint?: ReactNode; icon?: ReactNode }) {
    return (
        <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">{label}</CardTitle>
                {icon}
            </CardHeader>
            <CardContent>
                <div className="text-2xl font-bold tabular-nums">{value}</div>
                {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
            </CardContent>
        </Card>
    );
}

export function Panel({ title, children, action, className = '' }: { title: string; children: ReactNode; action?: ReactNode; className?: string }) {
    return (
        <Card className={className}>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                <CardTitle className="text-base">{title}</CardTitle>
                {action}
            </CardHeader>
            <CardContent>{children}</CardContent>
        </Card>
    );
}

// ─── Ranked table with an in-row magnitude bar ──────────────────────────────

export interface Column<T> {
    key: string;
    label: string;
    render?: (row: T) => ReactNode;
    align?: 'left' | 'right';
}

export function RankTable<T extends Record<string, any>>({
    rows, columns, barKey, limit = 10, empty = 'No data yet', onRowClick,
}: {
    rows: T[];
    columns: Column<T>[];
    /** Numeric column that sizes the background bar of the first cell. */
    barKey?: string;
    limit?: number;
    empty?: string;
    onRowClick?: (row: T) => void;
}) {
    const [expanded, setExpanded] = useState(false);
    if (!rows?.length) return <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>;
    const shown = expanded ? rows : rows.slice(0, limit);
    const max = barKey ? Math.max(...rows.map((r) => Number(r[barKey]) || 0), 1) : 1;
    return (
        <div>
            <table className="w-full text-sm">
                <thead>
                    <tr className="border-b text-xs text-muted-foreground">
                        {columns.map((c, i) => (
                            <th key={c.key} className={`py-2 font-medium ${i === 0 || c.align === 'left' ? 'text-left' : 'text-right'}`}>{c.label}</th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {shown.map((row, ri) => (
                        <tr key={ri} onClick={onRowClick ? () => onRowClick(row) : undefined}
                            className={`border-b border-border/50 last:border-0 ${onRowClick ? 'cursor-pointer hover:bg-muted/40' : ''}`}>
                            {columns.map((c, i) => {
                                const content = c.render ? c.render(row) : row[c.key];
                                if (i === 0) {
                                    const pct = barKey ? (100 * (Number(row[barKey]) || 0)) / max : 0;
                                    return (
                                        <td key={c.key} className="relative max-w-[16rem] py-2 pr-3">
                                            {barKey && (
                                                <span aria-hidden className="absolute inset-y-1 left-0 rounded-[4px] bg-[#3987e5]/20" style={{ width: `${pct}%` }} />
                                            )}
                                            <span className="relative block truncate pl-1.5" title={typeof content === 'string' ? content : undefined}>{content}</span>
                                        </td>
                                    );
                                }
                                return <td key={c.key} className={`py-2 pl-3 tabular-nums ${c.align === 'left' ? 'text-left' : 'text-right'}`}>{content}</td>;
                            })}
                        </tr>
                    ))}
                </tbody>
            </table>
            {rows.length > limit && (
                <button type="button" onClick={() => setExpanded(!expanded)} className="mt-2 text-xs text-muted-foreground hover:text-foreground">
                    {expanded ? 'Show less' : `Show all ${rows.length}`}
                </button>
            )}
        </div>
    );
}

// ─── Charts ───────────────────────────────────────────────────────────────────

function ChartTooltip({ active, payload, label, format }: any) {
    if (!active || !payload?.length) return null;
    return (
        <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-lg">
            <div className="mb-1 font-medium text-foreground">{label}</div>
            {payload.map((p: any) => (
                <div key={p.dataKey} className="flex items-center gap-2 text-muted-foreground">
                    <span className="inline-block h-2 w-2 rounded-full" style={{ background: p.color }} />
                    <span>{p.name}</span>
                    <span className="ml-auto pl-4 tabular-nums text-foreground">{format ? format(p.value) : p.value}</span>
                </div>
            ))}
        </div>
    );
}

const tickDate = (d: string) => (typeof d === 'string' && d.length >= 10 ? d.slice(5) : d);

export function TrendChart({ data, series, format }: {
    data: Record<string, any>[];
    series: { key: string; label: string }[];
    format?: (v: number) => string;
}) {
    if (!data?.length) return <p className="py-16 text-center text-sm text-muted-foreground">No data in this period</p>;
    return (
        <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={GRID} vertical={false} />
                    <XAxis dataKey="date" tickFormatter={tickDate} stroke={AXIS} fontSize={12} tickLine={false} axisLine={false} minTickGap={24} />
                    <YAxis stroke={AXIS} fontSize={12} tickLine={false} axisLine={false} width={48} tickFormatter={(v) => (format ? format(v) : fmtCompact(v))} />
                    <Tooltip content={<ChartTooltip format={format} />} cursor={{ stroke: AXIS, strokeDasharray: '3 3' }} />
                    {series.length > 1 && <Legend iconType="circle" wrapperStyle={{ fontSize: 12, color: AXIS }} />}
                    {series.map((s, i) => (
                        <Line key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={SERIES[i]} strokeWidth={2}
                            dot={data.length <= 31 ? { r: 3, strokeWidth: 0, fill: SERIES[i] } : false}
                            activeDot={{ r: 5, stroke: 'hsl(228 11% 8%)', strokeWidth: 2 }} />
                    ))}
                </LineChart>
            </ResponsiveContainer>
        </div>
    );
}

/**
 * Stacked daily bars by a category (model, provider). Keeps the top 7 categories by
 * total and folds the rest into "Other", so colours stay fixed per entity.
 */
export function StackedDailyBars({ rows, categoryKey, valueKey, format }: {
    rows: Record<string, any>[];
    categoryKey: string;
    valueKey: string;
    format?: (v: number) => string;
}) {
    if (!rows?.length) return <p className="py-16 text-center text-sm text-muted-foreground">No data in this period</p>;
    const totals = new Map<string, number>();
    for (const r of rows) totals.set(r[categoryKey], (totals.get(r[categoryKey]) ?? 0) + (Number(r[valueKey]) || 0));
    const ranked = Array.from(totals.entries()).sort((a, b) => b[1] - a[1]).map(([k]) => k);
    const keep = ranked.slice(0, 7);
    const hasOther = ranked.length > 7;
    const cats = hasOther ? [...keep, 'Other'] : keep;

    const byDate = new Map<string, Record<string, any>>();
    for (const r of rows) {
        const cat = keep.includes(r[categoryKey]) ? r[categoryKey] : 'Other';
        const entry = byDate.get(r.date) ?? { date: r.date };
        entry[cat] = (entry[cat] ?? 0) + (Number(r[valueKey]) || 0);
        byDate.set(r.date, entry);
    }
    const data = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));

    return (
        <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid stroke={GRID} vertical={false} />
                    <XAxis dataKey="date" tickFormatter={tickDate} stroke={AXIS} fontSize={12} tickLine={false} axisLine={false} minTickGap={24} />
                    <YAxis stroke={AXIS} fontSize={12} tickLine={false} axisLine={false} width={56} tickFormatter={(v) => (format ? format(v) : fmtCompact(v))} />
                    <Tooltip content={<ChartTooltip format={format} />} cursor={{ fill: 'hsl(228 8% 14% / 0.6)' }} />
                    {cats.length > 1 && <Legend iconType="circle" wrapperStyle={{ fontSize: 12, color: AXIS }} />}
                    {cats.map((c, i) => (
                        <Bar key={c} dataKey={c} name={c} stackId="a" maxBarSize={28}
                            fill={c === 'Other' ? OTHER_COLOR : SERIES[i]}
                            stroke="hsl(228 11% 8%)" strokeWidth={2}
                            radius={i === cats.length - 1 ? [4, 4, 0, 0] : 0} />
                    ))}
                </BarChart>
            </ResponsiveContainer>
        </div>
    );
}

/** Fetch a dashboard report for the selected period. */
export function useReport<T>(endpoint: string, value: PeriodValue) {
    const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
    const query = periodQuery(value);
    useEffect(() => {
        let cancelled = false;
        setState((s) => ({ ...s, loading: true }));
        fetch(`${endpoint}?${query}`)
            .then(async (r) => {
                const body = await r.json().catch(() => ({}));
                if (!r.ok) throw new Error(body?.error || `HTTP ${r.status}`);
                return body as T;
            })
            .then((data) => { if (!cancelled) setState({ data, error: null, loading: false }); })
            .catch((e: Error) => { if (!cancelled) setState({ data: null, error: e.message, loading: false }); });
        return () => { cancelled = true; };
    }, [endpoint, query]);
    return state;
}

export function ErrorNote({ message }: { message: string }) {
    const missing = /function .* does not exist|relation .* does not exist|Could not find the function/i.test(message);
    return (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm">
            <p className="font-medium">Couldn&apos;t load the report.</p>
            <p className="mt-1 text-muted-foreground">
                {missing
                    ? 'The analytics tables are not in the database yet. Run supabase/migrations/20261202_analytics_and_usage.sql in the Supabase SQL editor.'
                    : message}
            </p>
        </div>
    );
}

'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { cn } from '@/lib/utils';
import { formatDuration, formatMoney } from '@/lib/travel-search/format';
import type { FlightAnalysis, FlightOption, PartnerLink } from '@/lib/travel-search/types';
import { FlightResultCard } from './FlightResultCard';
import { PartnerDisclosure } from './PartnerDisclosure';
import { VerdictCard, type VerdictPick } from './VerdictCard';

type Sort = 'best' | 'cheapest' | 'fastest';
type StopsFilter = 'any' | 'direct' | 'max1';
type TimeFilter = 'any' | 'morning' | 'afternoon' | 'evening' | 'night';

const TIME_RANGES: Record<Exclude<TimeFilter, 'any'>, [number, number, string]> = {
    morning: [5, 12, 'Morning'],
    afternoon: [12, 18, 'Afternoon'],
    evening: [18, 24, 'Evening'],
    night: [0, 5, 'Night'],
};

const hourOf = (iso: string | null) => {
    const m = iso ? /T(\d{2}):/.exec(iso) : null;
    return m ? Number(m[1]) : null;
};

interface Props {
    options: FlightOption[];
    analysis: FlightAnalysis;
    currency: string;
    adults: number;
    compare?: PartnerLink[];
    warnings?: string[];
    departDate?: string;
    /** Show a short list with a link to the full search page. */
    limit?: number;
    seeAllHref?: string;
    showFilters?: boolean;
    onPickDate?: (date: string) => void;
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-pressed={active}
            className={cn(
                'rounded-full border px-3 py-1.5 text-xs transition-colors',
                active ? 'border-white/40 bg-white/10 text-white' : 'border-white/[0.1] text-slate-300 hover:border-white/25',
            )}
        >
            {children}
        </button>
    );
}

export function FlightResults({ options, analysis, currency, adults, compare = [], warnings = [], departDate, limit, seeAllHref, showFilters = true, onPickDate }: Props) {
    const [sort, setSort] = useState<Sort>('best');
    const [stops, setStops] = useState<StopsFilter>('any');
    const [time, setTime] = useState<TimeFilter>('any');
    const [airlines, setAirlines] = useState<string[]>([]);
    const [showAll, setShowAll] = useState(false);

    const airlineChoices = useMemo(() => {
        const counts = new Map<string, { name: string; from: number }>();
        for (const f of options) {
            const code = f.airlines[0];
            if (!code) continue;
            const prev = counts.get(code);
            if (!prev || f.pricePerPerson < prev.from) counts.set(code, { name: f.airlineNames[0] || code, from: f.pricePerPerson });
        }
        return Array.from(counts, ([code, v]) => ({ code, ...v })).sort((a, b) => a.from - b.from).slice(0, 8);
    }, [options]);

    const visible = useMemo(() => {
        const list = options.filter((f) => {
            if (stops === 'direct' && f.stops > 0) return false;
            if (stops === 'max1' && f.stops > 1) return false;
            if (airlines.length && !f.airlines.some((a) => airlines.includes(a))) return false;
            if (time !== 'any') {
                const h = hourOf(f.outbound.departAt);
                const [from, to] = TIME_RANGES[time];
                if (h == null || h < from || h >= to) return false;
            }
            return true;
        });
        const sorted = [...list];
        if (sort === 'cheapest') sorted.sort((a, b) => a.pricePerPerson - b.pricePerPerson);
        if (sort === 'fastest') sorted.sort((a, b) => (a.totalDurationMin ?? 1e9) - (b.totalDurationMin ?? 1e9));
        return sorted;
    }, [options, stops, airlines, time, sort]);

    const byId = (id: string | null) => (id ? options.find((f) => f.id === id) : undefined);
    const best = byId(analysis.bestId);
    const cheapest = byId(analysis.cheapestId);
    const fastest = byId(analysis.fastestId);
    const picks: VerdictPick[] = [
        best && { label: 'Best overall', value: formatMoney(best.pricePerPerson, currency), sub: `${best.airlineNames[0] || ''} · ${formatDuration(best.totalDurationMin)}`, targetId: `opt-${best.id}`, tone: 'amber' as const },
        cheapest && { label: 'Cheapest', value: formatMoney(cheapest.pricePerPerson, currency), sub: `${cheapest.airlineNames[0] || ''} · ${formatDuration(cheapest.totalDurationMin)}`, targetId: `opt-${cheapest.id}`, tone: 'green' as const },
        fastest && { label: 'Fastest', value: formatDuration(fastest.totalDurationMin), sub: `${fastest.airlineNames[0] || ''} · ${formatMoney(fastest.pricePerPerson, currency)}`, targetId: `opt-${fastest.id}`, tone: 'sky' as const },
    ].filter(Boolean) as VerdictPick[];

    const badge =
        analysis.priceLevel === 'low'
            ? { text: 'Prices are low', tone: 'green' as const }
            : analysis.priceLevel === 'high'
            ? { text: 'Prices are high', tone: 'amber' as const }
            : analysis.priceLevel === 'typical'
            ? { text: 'Typical prices', tone: 'sky' as const }
            : null;

    const cap = limit && !showAll ? limit : visible.length;

    return (
        <div className="space-y-5">
            {warnings.map((w) => (
                <div key={w} className="flex items-start gap-2.5 rounded-2xl border border-amber-500/25 bg-amber-950/30 p-3.5 text-xs text-amber-100">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                    <span>{w}</span>
                </div>
            ))}

            {options.length > 0 && (
                <VerdictCard
                    picks={picks}
                    lines={analysis.verdict}
                    badge={badge}
                    calendar={analysis.calendar}
                    selectedDate={departDate}
                    currency={currency}
                    onPickDate={onPickDate}
                />
            )}

            {options.length > 0 && showFilters && (
                <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-slate-400">Sort</span>
                        <Chip active={sort === 'best'} onClick={() => setSort('best')}>Best</Chip>
                        <Chip active={sort === 'cheapest'} onClick={() => setSort('cheapest')}>Cheapest</Chip>
                        <Chip active={sort === 'fastest'} onClick={() => setSort('fastest')}>Fastest</Chip>
                        <span className="mx-1 hidden h-4 w-px bg-white/10 sm:block" />
                        <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-slate-400">Stops</span>
                        <Chip active={stops === 'any'} onClick={() => setStops('any')}>Any</Chip>
                        <Chip active={stops === 'direct'} onClick={() => setStops('direct')}>Direct only</Chip>
                        <Chip active={stops === 'max1'} onClick={() => setStops('max1')}>Up to 1 stop</Chip>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-slate-400">Departs</span>
                        <Chip active={time === 'any'} onClick={() => setTime('any')}>Any time</Chip>
                        {(Object.keys(TIME_RANGES) as Exclude<TimeFilter, 'any'>[]).map((k) => (
                            <Chip key={k} active={time === k} onClick={() => setTime(k)}>{TIME_RANGES[k][2]}</Chip>
                        ))}
                    </div>
                    {airlineChoices.length > 1 && (
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-slate-400">Airlines</span>
                            {airlineChoices.map((a) => (
                                <Chip
                                    key={a.code}
                                    active={airlines.includes(a.code)}
                                    onClick={() => setAirlines((cur) => (cur.includes(a.code) ? cur.filter((c) => c !== a.code) : [...cur, a.code]))}
                                >
                                    {a.name} · {formatMoney(a.from, currency)}
                                </Chip>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {options.length > 0 && (
                <div className="space-y-3">
                    <p className="text-xs text-slate-400">
                        {visible.length} of {options.length} flights
                    </p>
                    {visible.slice(0, cap).map((f) => (
                        <FlightResultCard key={f.id} option={f} adults={adults} />
                    ))}
                    {visible.length === 0 && <p className="py-6 text-center text-sm text-slate-400">No flights match these filters.</p>}
                    {visible.length > cap && (
                        seeAllHref ? (
                            <Link href={seeAllHref} className="flex items-center justify-center gap-1.5 rounded-2xl border border-white/[0.1] py-3 text-sm text-slate-200 hover:bg-white/[0.04]">
                                See all {options.length} flights, with filters <ArrowRight className="h-4 w-4" />
                            </Link>
                        ) : (
                            <button type="button" onClick={() => setShowAll(true)} className="w-full rounded-2xl border border-white/[0.1] py-3 text-sm text-slate-200 hover:bg-white/[0.04]">
                                Show {visible.length - cap} more
                            </button>
                        )
                    )}
                </div>
            )}

            {compare.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-slate-400">{options.length ? 'Also compare on' : 'Search this trip on'}</span>
                    {compare.map((c) => (
                        <a
                            key={c.brand}
                            href={c.goUrl}
                            target="_blank"
                            rel="nofollow sponsored noopener"
                            className="rounded-full border border-white/15 px-3 py-1.5 text-xs text-slate-200 hover:border-white/30"
                        >
                            {c.label}
                        </a>
                    ))}
                </div>
            )}

            {(options.length > 0 || compare.length > 0) && <PartnerDisclosure kind="flights" />}
        </div>
    );
}

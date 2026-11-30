'use client';

import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { Link } from '@/i18n/routing';
import { cn } from '@/lib/utils';
import { formatMoney } from '@/lib/travel-search/format';
import type { HotelAnalysis, HotelOption, PartnerLink } from '@/lib/travel-search/types';
import { HotelResultCard } from './HotelResultCard';
import { PartnerDisclosure } from './PartnerDisclosure';
import { VerdictCard, type VerdictPick } from './VerdictCard';

type Sort = 'value' | 'cheapest' | 'rating' | 'distance';

interface Props {
    options: HotelOption[];
    analysis: HotelAnalysis;
    currency: string;
    compare?: PartnerLink[];
    warnings?: string[];
    limit?: number;
    seeAllHref?: string;
    showFilters?: boolean;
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

export function HotelResults({ options, analysis, currency, compare = [], warnings = [], limit, seeAllHref, showFilters = true }: Props) {
    const [sort, setSort] = useState<Sort>('value');
    const [minScore, setMinScore] = useState(0);
    const [minStars, setMinStars] = useState(0);
    const [maxPrice, setMaxPrice] = useState<number | null>(null);
    const [freeCancel, setFreeCancel] = useState(false);
    const [breakfast, setBreakfast] = useState(false);
    const [showAll, setShowAll] = useState(false);

    const priceSteps = useMemo(() => {
        if (!analysis.priceRange) return [];
        const [lo, hi] = analysis.priceRange;
        const med = analysis.medianPerNight ?? Math.round((lo + hi) / 2);
        return Array.from(new Set([Math.round(med * 0.75), med, Math.round(med * 1.5)])).filter((v) => v > lo && v < hi);
    }, [analysis.priceRange, analysis.medianPerNight]);

    const visible = useMemo(() => {
        const list = options.filter(
            (h) =>
                (minScore === 0 || (h.reviewScore ?? 0) >= minScore) &&
                (minStars === 0 || (h.stars ?? 0) >= minStars) &&
                (maxPrice == null || h.pricePerNight <= maxPrice) &&
                (!freeCancel || h.refundable) &&
                (!breakfast || h.breakfast),
        );
        const sorted = [...list];
        if (sort === 'cheapest') sorted.sort((a, b) => a.pricePerNight - b.pricePerNight);
        if (sort === 'rating') sorted.sort((a, b) => (b.reviewScore ?? 0) - (a.reviewScore ?? 0) || (b.reviewCount ?? 0) - (a.reviewCount ?? 0));
        if (sort === 'distance') sorted.sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9));
        return sorted;
    }, [options, minScore, minStars, maxPrice, freeCancel, breakfast, sort]);

    const byId = (id: string | null) => (id ? options.find((h) => h.id === id) : undefined);
    const value = byId(analysis.bestValueId);
    const cheapest = byId(analysis.cheapestId);
    const rated = byId(analysis.bestRatedId);
    const picks: VerdictPick[] = [
        value && { label: 'Best value', value: `${formatMoney(value.pricePerNight, currency)}/nt`, sub: value.name, targetId: `opt-${value.id}`, tone: 'amber' as const },
        cheapest && { label: 'Cheapest', value: `${formatMoney(cheapest.pricePerNight, currency)}/nt`, sub: cheapest.name, targetId: `opt-${cheapest.id}`, tone: 'green' as const },
        rated && { label: 'Top rated', value: `${rated.reviewScore?.toFixed(1)}/10`, sub: `${rated.name} · ${formatMoney(rated.pricePerNight, currency)}/nt`, targetId: `opt-${rated.id}`, tone: 'violet' as const },
    ].filter(Boolean) as VerdictPick[];

    const cap = limit && !showAll ? limit : visible.length;

    return (
        <div className="space-y-5">
            {warnings.map((w) => (
                <div key={w} className="flex items-start gap-2.5 rounded-2xl border border-amber-500/25 bg-amber-950/30 p-3.5 text-xs text-amber-100">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                    <span>{w}</span>
                </div>
            ))}

            {options.length > 0 && <VerdictCard picks={picks} lines={analysis.verdict} />}

            {options.length > 0 && showFilters && (
                <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-slate-400">Sort</span>
                        <Chip active={sort === 'value'} onClick={() => setSort('value')}>Best value</Chip>
                        <Chip active={sort === 'cheapest'} onClick={() => setSort('cheapest')}>Cheapest</Chip>
                        <Chip active={sort === 'rating'} onClick={() => setSort('rating')}>Guest rating</Chip>
                        <Chip active={sort === 'distance'} onClick={() => setSort('distance')}>Closest to centre</Chip>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-slate-400">Rating</span>
                        {[0, 7, 8, 9].map((s) => (
                            <Chip key={s} active={minScore === s} onClick={() => setMinScore(s)}>{s === 0 ? 'Any' : `${s}+`}</Chip>
                        ))}
                        <span className="mx-1 hidden h-4 w-px bg-white/10 sm:block" />
                        <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-slate-400">Stars</span>
                        {[0, 3, 4, 5].map((s) => (
                            <Chip key={s} active={minStars === s} onClick={() => setMinStars(s)}>{s === 0 ? 'Any' : s === 5 ? '5' : `${s}+`}</Chip>
                        ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="mr-1 font-mono text-[10px] uppercase tracking-wider text-slate-400">Price</span>
                        <Chip active={maxPrice == null} onClick={() => setMaxPrice(null)}>Any</Chip>
                        {priceSteps.map((p) => (
                            <Chip key={p} active={maxPrice === p} onClick={() => setMaxPrice(p)}>Up to {formatMoney(p, currency)}</Chip>
                        ))}
                        <span className="mx-1 hidden h-4 w-px bg-white/10 sm:block" />
                        <Chip active={freeCancel} onClick={() => setFreeCancel((v) => !v)}>Free cancellation</Chip>
                        <Chip active={breakfast} onClick={() => setBreakfast((v) => !v)}>Breakfast</Chip>
                    </div>
                </div>
            )}

            {options.length > 0 && (
                <div className="space-y-3">
                    <p className="text-xs text-slate-400">
                        {visible.length} of {options.length} hotels
                    </p>
                    {visible.slice(0, cap).map((h) => (
                        <HotelResultCard key={h.id} option={h} />
                    ))}
                    {visible.length === 0 && <p className="py-6 text-center text-sm text-slate-400">No hotels match these filters.</p>}
                    {visible.length > cap && (
                        seeAllHref ? (
                            <Link href={seeAllHref} className="flex items-center justify-center gap-1.5 rounded-2xl border border-white/[0.1] py-3 text-sm text-slate-200 hover:bg-white/[0.04]">
                                See all {options.length} hotels, with filters <ArrowRight className="h-4 w-4" />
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
                    <span className="text-xs text-slate-400">{options.length ? 'Also compare on' : 'Search these dates on'}</span>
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

            {(options.length > 0 || compare.length > 0) && <PartnerDisclosure kind="hotels" />}
        </div>
    );
}

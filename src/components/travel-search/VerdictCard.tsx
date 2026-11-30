'use client';

import { Sparkles } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatMoney, shortDate } from '@/lib/travel-search/format';
import type { CalendarDay } from '@/lib/travel-search/types';

export interface VerdictPick {
    label: string;
    value: string;
    sub?: string;
    /** Element id of the result card to scroll to. */
    targetId?: string;
    tone: 'green' | 'amber' | 'sky' | 'violet';
}

const TONES: Record<VerdictPick['tone'], string> = {
    green: 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200',
    amber: 'border-amber-400/30 bg-amber-500/10 text-amber-200',
    sky: 'border-sky-400/30 bg-sky-500/10 text-sky-200',
    violet: 'border-violet-400/30 bg-violet-500/10 text-violet-200',
};

interface Props {
    picks: VerdictPick[];
    lines: string[];
    badge?: { text: string; tone: VerdictPick['tone'] } | null;
    calendar?: CalendarDay[];
    selectedDate?: string;
    currency?: string;
    onPickDate?: (date: string) => void;
}

/** "What should I pick" summary at the top of a result list. */
export function VerdictCard({ picks, lines, badge, calendar, selectedDate, currency = 'USD', onPickDate }: Props) {
    const minDay = calendar?.length ? Math.min(...calendar.map((d) => d.price)) : null;
    return (
        <section className="apple-glass-card rounded-3xl p-5 md:p-6" aria-label="Our analysis">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 font-serif text-lg font-bold text-white">
                    <Sparkles className="h-4 w-4 text-amber-300" /> Our pick for you
                </h3>
                {badge && <span className={cn('rounded-full border px-2.5 py-1 font-mono text-[11px]', TONES[badge.tone])}>{badge.text}</span>}
            </div>

            {picks.length > 0 && (
                <div className="mb-4 grid gap-2.5 sm:grid-cols-3">
                    {picks.map((p) => (
                        <a
                            key={p.label}
                            href={p.targetId ? `#${p.targetId}` : undefined}
                            className={cn('block rounded-2xl border p-3.5 transition-colors hover:brightness-125', TONES[p.tone])}
                        >
                            <p className="font-mono text-[10px] uppercase tracking-wider opacity-80">{p.label}</p>
                            <p className="mt-0.5 text-xl font-bold text-white">{p.value}</p>
                            {p.sub && <p className="mt-0.5 truncate text-xs text-slate-300">{p.sub}</p>}
                        </a>
                    ))}
                </div>
            )}

            {lines.length > 0 && (
                <ul className="space-y-1.5">
                    {lines.map((l) => (
                        <li key={l} className="flex gap-2 text-sm leading-relaxed text-slate-200">
                            <span className="text-emerald-300">›</span>
                            <span>{l}</span>
                        </li>
                    ))}
                </ul>
            )}

            {calendar && calendar.length > 1 && (
                <div className="mt-5">
                    <p className="mb-2 font-mono text-[10px] uppercase tracking-wider text-slate-400">
                        Cheapest fare by departure day{onPickDate ? ' (tap a day to search it)' : ''}
                    </p>
                    <div className="grid grid-cols-7 gap-1.5">
                        {calendar.map((d) => {
                            const isSel = d.date === selectedDate;
                            const isMin = d.price === minDay;
                            return (
                                <button
                                    key={d.date}
                                    type="button"
                                    disabled={!onPickDate || isSel}
                                    onClick={() => onPickDate?.(d.date)}
                                    className={cn(
                                        'rounded-xl border px-1 py-2 text-center transition-colors',
                                        isSel ? 'border-white/40 bg-white/10' : 'border-white/[0.08] bg-slate-950/40 hover:bg-white/[0.06]',
                                        isMin && !isSel && 'border-emerald-400/40',
                                        'disabled:cursor-default',
                                    )}
                                >
                                    <span className="block text-[10px] text-slate-400">{shortDate(d.date)}</span>
                                    <span className={cn('block text-xs font-semibold', isMin ? 'text-emerald-300' : 'text-white')}>
                                        {formatMoney(d.price, currency)}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}
        </section>
    );
}

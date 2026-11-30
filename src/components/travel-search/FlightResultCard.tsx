'use client';

import { useState } from 'react';
import { ExternalLink, Radio, Clock3 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatDuration, formatMoney, localTime, shortDate, stopsLabel } from '@/lib/travel-search/format';
import type { FlightLeg, FlightOption, FlightTag } from '@/lib/travel-search/types';

const TAG_STYLE: Record<FlightTag, { label: string; cls: string }> = {
    best: { label: 'Best overall', cls: 'border-amber-400/35 bg-amber-500/10 text-amber-200' },
    cheapest: { label: 'Cheapest', cls: 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200' },
    fastest: { label: 'Fastest', cls: 'border-sky-400/35 bg-sky-500/10 text-sky-200' },
    direct: { label: 'Direct', cls: 'border-white/15 bg-white/[0.05] text-slate-200' },
};

function AirlineLogo({ code, name }: { code?: string; name: string }) {
    const [failed, setFailed] = useState(false);
    if (code && !failed) {
        return (
            // Airline logos from the Travelpayouts/Aviasales image CDN.
            // eslint-disable-next-line @next/next/no-img-element
            <img
                src={`https://pics.avs.io/64/64/${code}.png`}
                alt=""
                width={40}
                height={40}
                loading="lazy"
                onError={() => setFailed(true)}
                className="h-10 w-10 shrink-0 rounded-xl bg-white object-contain p-1"
            />
        );
    }
    return (
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/[0.12] bg-white/[0.06] text-sm font-semibold text-white">
            {(code || name || '✈').slice(0, 2)}
        </div>
    );
}

function LegRow({ leg, label }: { leg: FlightLeg; label: string }) {
    const dep = localTime(leg.departAt);
    const arr = localTime(leg.arriveAt);
    return (
        <div className="flex items-center gap-3">
            <span className="w-10 shrink-0 font-mono text-[10px] uppercase text-slate-500">{label}</span>
            <div className="min-w-0 text-right">
                <p className="font-mono text-sm font-semibold text-white">{dep || '—'}</p>
                <p className="font-mono text-[11px] text-slate-400">{leg.from}</p>
            </div>
            <div className="flex min-w-[88px] flex-1 flex-col items-center">
                <span className="text-[11px] text-slate-300">{formatDuration(leg.durationMin) || '—'}</span>
                <span className="relative my-1 block h-px w-full bg-white/20">
                    {leg.stops > 0 && <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber-300" />}
                </span>
                <span className={cn('text-[11px]', leg.stops === 0 ? 'text-emerald-300' : 'text-amber-200')}>
                    {stopsLabel(leg.stops)}
                    {leg.via.length ? ` · ${leg.via.join(', ')}` : ''}
                </span>
            </div>
            <div className="min-w-0">
                <p className="font-mono text-sm font-semibold text-white">{arr || ''}</p>
                <p className="font-mono text-[11px] text-slate-400">{leg.to}</p>
            </div>
            {leg.departAt && <span className="hidden shrink-0 text-[11px] text-slate-500 md:block">{shortDate(leg.departAt)}</span>}
        </div>
    );
}

export function FlightResultCard({ option, adults }: { option: FlightOption; adults: number }) {
    const name = option.airlineNames.join(' + ') || option.airlines.join(' + ') || 'Airline';
    return (
        <article
            id={`opt-${option.id}`}
            className={cn(
                'apple-glass-card scroll-mt-28 rounded-2xl p-4 md:p-5',
                option.tags.includes('best') && 'ring-1 ring-amber-300/30',
            )}
        >
            <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
                <div className="flex min-w-0 items-center gap-3 lg:w-52">
                    <AirlineLogo code={option.airlines[0]} name={name} />
                    <div className="min-w-0">
                        <p className="truncate font-semibold text-white">{name}</p>
                        <p className="truncate font-mono text-[11px] text-slate-400">{option.flightNumbers.join(' · ') || ' '}</p>
                    </div>
                </div>

                <div className="min-w-0 flex-1 space-y-2.5">
                    <LegRow leg={option.outbound} label={option.inbound ? 'Out' : ''} />
                    {option.inbound && <LegRow leg={option.inbound} label="Back" />}
                </div>

                <div className="flex items-end justify-between gap-3 border-t border-white/[0.08] pt-3 lg:w-48 lg:flex-col lg:items-end lg:border-l lg:border-t-0 lg:pl-5 lg:pt-0">
                    <div className="lg:text-right">
                        <p className="text-2xl font-bold text-white">{formatMoney(option.pricePerPerson, option.currency)}</p>
                        <p className="text-[11px] text-slate-400">
                            per person{option.inbound ? ', return' : ''}
                            {adults > 1 ? ` · ${formatMoney(option.price, option.currency)} total` : ''}
                        </p>
                        <p className="mt-0.5 flex items-center gap-1 text-[10px] text-slate-500 lg:justify-end">
                            {option.isLive ? <Radio className="h-3 w-3 text-emerald-300" /> : <Clock3 className="h-3 w-3" />}
                            {option.isLive ? 'Live fare' : 'Recent price'}
                        </p>
                    </div>
                    <a
                        href={option.book.goUrl}
                        target="_blank"
                        rel="nofollow sponsored noopener"
                        className="btn-apple-primary inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold"
                    >
                        View on {option.book.label} <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                </div>
            </div>

            {option.tags.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                    {option.tags.map((t) => (
                        <span key={t} className={cn('rounded-full border px-2 py-0.5 font-mono text-[10px]', TAG_STYLE[t].cls)}>
                            {TAG_STYLE[t].label}
                        </span>
                    ))}
                </div>
            )}
        </article>
    );
}

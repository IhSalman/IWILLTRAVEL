'use client';

import { useState } from 'react';
import { BedDouble, Coffee, ExternalLink, MapPin, ShieldCheck, Star } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatMoney } from '@/lib/travel-search/format';
import type { HotelOption, HotelTag } from '@/lib/travel-search/types';

const TAG_STYLE: Partial<Record<HotelTag, { label: string; cls: string }>> = {
    'best-value': { label: 'Best value', cls: 'border-amber-400/35 bg-amber-500/10 text-amber-200' },
    cheapest: { label: 'Cheapest', cls: 'border-emerald-400/35 bg-emerald-500/10 text-emerald-200' },
    'best-rated': { label: 'Top rated', cls: 'border-violet-400/35 bg-violet-500/10 text-violet-200' },
    closest: { label: 'Most central', cls: 'border-sky-400/35 bg-sky-500/10 text-sky-200' },
};

function scoreWord(s: number): string {
    if (s >= 9) return 'Exceptional';
    if (s >= 8.5) return 'Excellent';
    if (s >= 8) return 'Very good';
    if (s >= 7) return 'Good';
    if (s >= 6) return 'Okay';
    return 'Mixed';
}

function Photo({ src, alt }: { src: string | null; alt: string }) {
    const [failed, setFailed] = useState(false);
    if (!src || failed) {
        return (
            <div className="flex h-40 w-full items-center justify-center bg-white/[0.04] sm:h-full sm:w-52">
                <BedDouble className="h-8 w-8 text-slate-600" />
            </div>
        );
    }
    return (
        // Hotel photos come from LiteAPI's image CDN.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className="h-40 w-full object-cover sm:h-full sm:w-52" />
    );
}

export function HotelResultCard({ option }: { option: HotelOption }) {
    const tags = option.tags.filter((t) => TAG_STYLE[t]);
    return (
        <article
            id={`opt-${option.id}`}
            className={cn(
                'apple-glass-card flex scroll-mt-28 flex-col overflow-hidden rounded-2xl sm:flex-row',
                option.tags.includes('best-value') && 'ring-1 ring-amber-300/30',
            )}
        >
            <div className="relative shrink-0 sm:min-h-[176px]">
                <Photo src={option.photo} alt={option.name} />
            </div>

            <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 md:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                        <h4 className="font-serif text-base font-bold leading-snug text-white">{option.name}</h4>
                        {option.stars ? (
                            <div className="mt-1 flex items-center gap-0.5" aria-label={`${option.stars} stars`}>
                                {Array.from({ length: Math.round(option.stars) }).map((_, i) => (
                                    <Star key={i} className="h-3 w-3 fill-amber-300 text-amber-300" />
                                ))}
                            </div>
                        ) : null}
                        {(option.distanceKm != null || option.address) && (
                            <p className="mt-1.5 flex items-start gap-1 text-xs text-slate-400">
                                <MapPin className="mt-0.5 h-3 w-3 shrink-0" />
                                <span className="line-clamp-1">
                                    {option.distanceKm != null
                                        ? `${option.distanceKm < 1 ? `${Math.round(option.distanceKm * 1000)} m` : `${option.distanceKm.toFixed(1)} km`} from centre`
                                        : ''}
                                    {option.distanceKm != null && option.address ? ' · ' : ''}
                                    {option.address || ''}
                                </span>
                            </p>
                        )}
                    </div>
                    {option.reviewScore != null && (
                        <div className="flex items-center gap-2">
                            <div className="text-right">
                                <p className="text-xs font-semibold text-white">{scoreWord(option.reviewScore)}</p>
                                {option.reviewCount ? <p className="text-[10px] text-slate-400">{option.reviewCount.toLocaleString('en-US')} reviews</p> : null}
                            </div>
                            <span className="rounded-lg rounded-bl-none bg-sky-600 px-2 py-1 text-sm font-bold text-white">{option.reviewScore.toFixed(1)}</span>
                        </div>
                    )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                    {tags.map((t) => (
                        <span key={t} className={cn('rounded-full border px-2 py-0.5 font-mono text-[10px]', TAG_STYLE[t]!.cls)}>
                            {TAG_STYLE[t]!.label}
                        </span>
                    ))}
                    {option.refundable && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 px-2 py-0.5 text-[10px] text-emerald-200">
                            <ShieldCheck className="h-3 w-3" /> Free cancellation available
                        </span>
                    )}
                    {option.breakfast && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-white/15 px-2 py-0.5 text-[10px] text-slate-200">
                            <Coffee className="h-3 w-3" /> Breakfast available
                        </span>
                    )}
                </div>

                <div className="mt-auto flex flex-wrap items-end justify-between gap-3 border-t border-white/[0.08] pt-3">
                    <div>
                        <p className="text-2xl font-bold text-white">
                            {formatMoney(option.pricePerNight, option.currency)}
                            <span className="ml-1 text-xs font-normal text-slate-400">/ night</span>
                        </p>
                        <p className="text-[11px] text-slate-400">
                            {formatMoney(option.totalPrice, option.currency)} for {option.nights} night{option.nights === 1 ? '' : 's'}
                            {option.roomName ? ` · ${option.roomName}` : ''}
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {option.compare.map((c) => (
                            <a
                                key={c.brand}
                                href={c.goUrl}
                                target="_blank"
                                rel="nofollow sponsored noopener"
                                className="rounded-full border border-white/15 px-3 py-1.5 text-[11px] text-slate-300 transition-colors hover:border-white/30 hover:text-white"
                            >
                                {c.label}
                            </a>
                        ))}
                        <a
                            href={option.book.goUrl}
                            target="_blank"
                            rel="nofollow sponsored noopener"
                            className="btn-apple-primary inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold"
                        >
                            View on {option.book.label} <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                    </div>
                </div>
            </div>
        </article>
    );
}

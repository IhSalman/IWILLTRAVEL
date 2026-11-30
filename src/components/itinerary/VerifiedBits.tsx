'use client';

/**
 * Small UI pieces that show what was actually verified, instead of fixed
 * "Verified" labels: a per-place badge, header chips with real counts, and
 * the day's lunch/dinner picks with distance and opening status.
 */
import { ShieldCheck, ShieldAlert, Utensils, ExternalLink, Clock, Footprints, BookOpen } from 'lucide-react';

export interface VerificationInfo {
    status: 'verified' | 'needs_check';
    sources?: string[];
    checks?: string[];
    checkedAt?: string;
}

export interface QualityReportInfo {
    destination: string;
    stops: number;
    verifiedStops: number;
    meals: number;
    mealsVerifiedOpen: number;
    routeLegs: number;
    routeLegsWithTimes: number;
    replaced?: unknown[];
    dropped?: unknown[];
    checkedAt?: string;
}

export interface MealInfo {
    kind: 'lunch' | 'dinner';
    name: string;
    placeId: string;
    address?: string;
    rating?: number;
    totalRatings?: number;
    priceLevel?: string | null;
    googleMapsUri?: string | null;
    distanceM: number;
    walkMinutes: number;
    openAtMealTime: boolean;
    dietaryNote?: string;
    time: string;
    anchorName: string;
    alternates?: Omit<MealInfo, 'kind' | 'time' | 'anchorName' | 'alternates'>[];
}

const fmtDate = (iso?: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

export function placeMapsUrl(p: { name?: string; title?: string; placeId?: string; googleMapsUri?: string | null; address?: string }): string {
    if (p.googleMapsUri) return p.googleMapsUri;
    const name = p.name || p.title || '';
    if (p.placeId) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(name)}&query_place_id=${p.placeId}`;
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name} ${p.address || ''}`.trim())}`;
}

/** Per-place badge. Trips made before verification existed say so instead of claiming it. */
export function VerificationBadge({ verification, destination }: { verification?: VerificationInfo; destination?: string }) {
    if (!verification) {
        return (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-white/[0.1] text-[11px] text-slate-400">
                <ShieldAlert className="w-3 h-3" /> Created before place verification
            </span>
        );
    }
    const ok = verification.status === 'verified';
    const openChecked = verification.checks?.includes('open_at_time');
    const wiki = verification.sources?.includes('wikipedia');
    const title = [
        ok ? 'Checked on Google Maps: exists, operating, inside the destination' : 'Some details could not be confirmed',
        openChecked ? 'Open at the planned time' : 'Opening hours not confirmed for this time',
        wiki ? 'Also matched on Wikipedia' : '',
    ]
        .filter(Boolean)
        .join(' · ');
    return (
        <span
            title={title}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[11px] ${
                ok ? 'border-emerald-400/30 bg-emerald-500/10 text-emerald-200' : 'border-amber-400/30 bg-amber-500/10 text-amber-200'
            }`}
        >
            {ok ? <ShieldCheck className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}
            {ok ? `Verified on Google Maps${destination ? ` · in ${destination.split(',')[0]}` : ''}` : 'Check details before visiting'}
            {ok && verification.checkedAt ? <span className="text-emerald-300/70"> · {fmtDate(verification.checkedAt)}</span> : null}
            {wiki ? <BookOpen className="w-3 h-3 ml-0.5 opacity-80" aria-label="Matched on Wikipedia" /> : null}
        </span>
    );
}

/** Header chips with the verifier's real counts; nothing at all for older trips. */
export function QualityChips({ report }: { report?: QualityReportInfo | null }) {
    if (!report) return null;
    const chip = 'inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-white/[0.1] text-xs text-slate-300';
    return (
        <>
            <span className={chip} title={`All stops were checked against Google Maps and the boundary of ${report.destination}.`}>
                <ShieldCheck className="w-3 h-3 text-sage-400" /> {report.verifiedStops}/{report.stops} places verified in {report.destination.split(',')[0]}
            </span>
            {report.meals > 0 && (
                <span className={chip}>
                    <Utensils className="w-3 h-3 text-orange-300" /> {report.mealsVerifiedOpen}/{report.meals} meals open at the planned time
                </span>
            )}
            {report.routeLegs > 0 && (
                <span className={chip}>
                    <Clock className="w-3 h-3 text-sunrise-300" /> {report.routeLegsWithTimes}/{report.routeLegs} travel times from Google
                </span>
            )}
        </>
    );
}

function MealRow({ meal }: { meal: MealInfo }) {
    return (
        <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.08] space-y-2">
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <p className="text-[11px] uppercase tracking-wide text-orange-300">
                        {meal.kind === 'lunch' ? 'Lunch' : 'Dinner'} · {meal.time}
                    </p>
                    <a href={placeMapsUrl(meal)} target="_blank" rel="noreferrer" className="block text-sm font-medium text-slate-100 hover:text-sky-300 truncate">
                        {meal.name}
                    </a>
                    <p className="text-xs text-slate-400 flex items-center gap-1 mt-0.5">
                        <Footprints className="w-3 h-3" /> {meal.walkMinutes} min walk ({meal.distanceM} m) from {meal.anchorName}
                    </p>
                </div>
                <div className="text-right flex-shrink-0 space-y-1">
                    {meal.rating ? <p className="text-xs text-amber-300 font-mono">★{meal.rating.toFixed(1)}{meal.totalRatings ? ` (${meal.totalRatings.toLocaleString()})` : ''}</p> : null}
                    <p className={`text-[10px] ${meal.openAtMealTime ? 'text-emerald-300' : 'text-slate-400'}`}>
                        {meal.openAtMealTime ? 'Open at this time' : 'Hours not listed'}
                    </p>
                </div>
            </div>
            {meal.dietaryNote && <p className="text-[11px] text-sky-200">{meal.dietaryNote}</p>}
            {meal.alternates?.length ? (
                <div className="flex flex-wrap gap-1.5 pt-1 border-t border-white/[0.06]">
                    <span className="text-[10px] text-slate-500 self-center">Or:</span>
                    {meal.alternates.map((alt) => (
                        <a
                            key={alt.placeId}
                            href={placeMapsUrl(alt)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/[0.04] border border-white/[0.08] text-[11px] text-slate-300 hover:text-white"
                        >
                            {alt.name} {alt.rating ? <span className="text-amber-300">★{alt.rating.toFixed(1)}</span> : null} · {alt.walkMinutes} min
                            <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                    ))}
                </div>
            ) : null}
        </div>
    );
}

/** Lunch and dinner for one day, with honest notes when nothing verified was found. */
export function DayMeals({ meals, notes }: { meals?: { lunch?: MealInfo | null; dinner?: MealInfo | null } | null; notes?: string[] }) {
    const list = [meals?.lunch, meals?.dinner].filter((m): m is MealInfo => !!m);
    if (!list.length && !notes?.length) return null;
    return (
        <div>
            <p className="text-xs font-semibold text-slate-300 mb-2 flex items-center gap-1.5">
                <Utensils className="w-3.5 h-3.5 text-orange-300" /> Where to eat (checked on Google Maps)
            </p>
            <div className="space-y-2">
                {list.map((m) => (
                    <MealRow key={`${m.kind}-${m.placeId}`} meal={m} />
                ))}
                {notes?.map((n, i) => (
                    <p key={i} className="text-[11px] text-slate-400">{n}</p>
                ))}
            </div>
        </div>
    );
}

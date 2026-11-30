'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Loader2, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DestinationAutocomplete } from '@/components/trip/DestinationAutocomplete';
import { HotelResults } from '@/components/travel-search/HotelResults';
import type { HotelSearchResult } from '@/lib/travel-search/types';

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'INR', 'AED', 'SGD', 'JPY'];
const YMD = /^\d{4}-\d{2}-\d{2}$/;

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);
const fieldCls =
    'h-12 w-full rounded-2xl border border-white/[0.1] bg-slate-950/65 px-3 text-sm font-medium text-white [color-scheme:dark] focus:outline-none focus-visible:ring-1 focus-visible:ring-white/[0.25]';

export default function HotelSearchClient() {
    const params = useSearchParams();
    const router = useRouter();
    const pathname = usePathname();

    const [dest, setDest] = useState(() => params.get('dest') || '');
    const [placeId, setPlaceId] = useState<string | null>(() => params.get('pid'));
    const [checkIn, setCheckIn] = useState(() => (YMD.test(params.get('in') || '') ? params.get('in')! : addDays(today(), 21)));
    const [checkOut, setCheckOut] = useState(() => (YMD.test(params.get('out') || '') ? params.get('out')! : addDays(today(), 24)));
    const [adults, setAdults] = useState(() => Math.min(9, Math.max(1, Number(params.get('adults')) || 2)));
    const [currency, setCurrency] = useState(() => (CURRENCIES.includes(params.get('cur') || '') ? params.get('cur')! : 'USD'));

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState<HotelSearchResult | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const resultsRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const qDest = params.get('dest');
        const qIn = params.get('in');
        const qOut = params.get('out');
        if (!qDest || !qIn || !qOut || !YMD.test(qIn) || !YMD.test(qOut)) return;
        abortRef.current?.abort();
        const ctrl = new AbortController();
        abortRef.current = ctrl;
        setLoading(true);
        setError('');
        fetch('/api/hotels', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: ctrl.signal,
            body: JSON.stringify({
                destination: qDest,
                placeId: params.get('pid') || null,
                checkIn: qIn,
                checkOut: qOut,
                adults: Math.min(9, Math.max(1, Number(params.get('adults')) || 2)),
                currency: params.get('cur') || 'USD',
                surface: 'hotel-search',
            }),
        })
            .then(async (res) => {
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data?.details?.formErrors?.[0] || Object.values(data?.details?.fieldErrors || {})?.[0]?.toString() || data?.error || 'Search failed');
                setResult(data as HotelSearchResult);
                requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
            })
            .catch((err) => {
                if (err?.name !== 'AbortError') setError(err?.message || 'Search failed. Please try again.');
            })
            .finally(() => {
                if (abortRef.current === ctrl) setLoading(false);
            });
        return () => ctrl.abort();
    }, [params]);

    const canSearch = dest.trim().length >= 2 && YMD.test(checkIn) && YMD.test(checkOut) && checkOut > checkIn;

    const submit = () => {
        if (!canSearch) return;
        const q = new URLSearchParams({ dest: dest.trim(), in: checkIn, out: checkOut, adults: String(adults), cur: currency });
        if (placeId) q.set('pid', placeId);
        router.push(`${pathname}?${q}`, { scroll: false });
    };

    return (
        <div className="space-y-10">
            <form
                className="apple-glass-card space-y-5 rounded-[32px] p-5 md:p-8"
                onSubmit={(e) => {
                    e.preventDefault();
                    submit();
                }}
            >
                <div className="space-y-1.5">
                    <span className="pl-1 font-mono text-xs uppercase text-slate-300">Where to?</span>
                    <DestinationAutocomplete
                        value={dest}
                        placeId={placeId}
                        onTextChange={(t) => {
                            setDest(t);
                            setPlaceId(null);
                        }}
                        onPick={(p) => {
                            setDest(p.label);
                            setPlaceId(p.placeId);
                        }}
                        onSubmit={submit}
                        suggestOnMount={false}
                        placeholder="City, e.g. Barcelona"
                    />
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="space-y-1.5">
                        <label htmlFor="hs-in" className="pl-1 font-mono text-xs uppercase text-slate-300">Check-in</label>
                        <input
                            id="hs-in"
                            type="date"
                            min={today()}
                            value={checkIn}
                            onChange={(e) => {
                                setCheckIn(e.target.value);
                                if (e.target.value >= checkOut) setCheckOut(addDays(e.target.value, 2));
                            }}
                            className={fieldCls}
                        />
                    </div>
                    <div className="space-y-1.5">
                        <label htmlFor="hs-out" className="pl-1 font-mono text-xs uppercase text-slate-300">Check-out</label>
                        <input id="hs-out" type="date" min={addDays(checkIn || today(), 1)} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} className={fieldCls} />
                    </div>
                    <div className="space-y-1.5">
                        <label htmlFor="hs-adults" className="pl-1 font-mono text-xs uppercase text-slate-300">Guests</label>
                        <select id="hs-adults" value={adults} onChange={(e) => setAdults(Number(e.target.value))} className={fieldCls}>
                            {Array.from({ length: 9 }, (_, i) => i + 1).map((n) => (
                                <option key={n} value={n}>
                                    {n} adult{n > 1 ? 's' : ''}, 1 room
                                </option>
                            ))}
                        </select>
                    </div>
                    <div className="space-y-1.5">
                        <label htmlFor="hs-cur" className="pl-1 font-mono text-xs uppercase text-slate-300">Currency</label>
                        <select id="hs-cur" value={currency} onChange={(e) => setCurrency(e.target.value)} className={fieldCls}>
                            {CURRENCIES.map((c) => (
                                <option key={c} value={c}>
                                    {c}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>

                <button
                    type="submit"
                    disabled={!canSearch || loading}
                    className="btn-apple-primary flex h-12 w-full items-center justify-center gap-2 rounded-2xl text-sm font-semibold disabled:pointer-events-none disabled:opacity-45"
                >
                    {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                    {loading ? 'Comparing hotels…' : 'Find the best hotels'}
                </button>

                {error && <p className="rounded-2xl border border-rose-500/25 bg-rose-950/35 p-3.5 text-xs text-rose-200">{error}</p>}
            </form>

            <div ref={resultsRef} className="scroll-mt-28">
                {loading && !result && (
                    <div className="space-y-3" aria-busy="true">
                        {[0, 1, 2].map((i) => (
                            <div key={i} className="apple-glass-card h-44 animate-pulse rounded-2xl" />
                        ))}
                    </div>
                )}
                {result && (
                    <div className={cn('transition-opacity', loading && 'opacity-50')}>
                        <h2 className="mb-4 font-serif text-2xl font-bold text-white">
                            Hotels in {result.query.destination} · {result.query.nights} night{result.query.nights === 1 ? '' : 's'}
                        </h2>
                        <HotelResults
                            options={result.options}
                            analysis={result.analysis}
                            currency={result.query.currency}
                            compare={result.compare}
                            warnings={result.meta.warnings}
                        />
                    </div>
                )}
            </div>
        </div>
    );
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeftRight, Loader2, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { AirportInput, type AirportValue } from '@/components/travel-search/AirportInput';
import { FlightResults } from '@/components/travel-search/FlightResults';
import type { FlightSearchResult } from '@/lib/travel-search/types';

const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'INR', 'AED', 'SGD', 'JPY'];
const YMD = /^\d{4}-\d{2}-\d{2}$/;

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);
const fieldCls =
    'h-12 w-full rounded-2xl border border-white/[0.1] bg-slate-950/65 px-3 text-sm font-medium text-white [color-scheme:dark] focus:outline-none focus-visible:ring-1 focus-visible:ring-white/[0.25]';

const airportFromParam = (v: string | null): AirportValue => ({ text: v || '', code: v && /^[A-Z]{3}$/.test(v) ? v : null });

export default function FlightSearchClient() {
    const params = useSearchParams();
    const router = useRouter();
    const pathname = usePathname();

    const [from, setFrom] = useState<AirportValue>(() => airportFromParam(params.get('from')));
    const [to, setTo] = useState<AirportValue>(() => airportFromParam(params.get('to')));
    const [depart, setDepart] = useState(() => (YMD.test(params.get('depart') || '') ? params.get('depart')! : addDays(today(), 21)));
    const [ret, setRet] = useState(() => {
        if (YMD.test(params.get('return') || '')) return params.get('return')!;
        if (params.get('depart')) return ''; // a shared one-way search
        return addDays(addDays(today(), 21), 7);
    });
    const [roundTrip, setRoundTrip] = useState(() => (params.get('depart') ? !!params.get('return') : true));
    const [adults, setAdults] = useState(() => Math.min(9, Math.max(1, Number(params.get('adults')) || 1)));
    const [currency, setCurrency] = useState(() => (CURRENCIES.includes(params.get('cur') || '') ? params.get('cur')! : 'USD'));

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [result, setResult] = useState<FlightSearchResult | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const resultsRef = useRef<HTMLDivElement>(null);

    // Run the search whenever the URL holds a complete query (shareable, back button works).
    useEffect(() => {
        const qFrom = params.get('from');
        const qTo = params.get('to');
        const qDepart = params.get('depart');
        if (!qFrom || !qTo || !qDepart || !YMD.test(qDepart)) return;
        const qReturn = params.get('return');
        abortRef.current?.abort();
        const ctrl = new AbortController();
        abortRef.current = ctrl;
        setLoading(true);
        setError('');
        fetch('/api/flights', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: ctrl.signal,
            body: JSON.stringify({
                origin: qFrom,
                destination: qTo,
                departureDate: qDepart,
                returnDate: qReturn && YMD.test(qReturn) ? qReturn : null,
                adults: Math.min(9, Math.max(1, Number(params.get('adults')) || 1)),
                currency: params.get('cur') || 'USD',
                surface: 'flight-search',
            }),
        })
            .then(async (res) => {
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data?.details?.formErrors?.[0] || Object.values(data?.details?.fieldErrors || {})?.[0]?.toString() || data?.error || 'Search failed');
                setResult(data as FlightSearchResult);
                setFrom({ text: data.query.originName, code: data.query.origin });
                setTo({ text: data.query.destinationName, code: data.query.destination });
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

    const pushSearch = useCallback(
        (over: Partial<{ depart: string; ret: string }> = {}) => {
            const d = over.depart ?? depart;
            const r = roundTrip ? over.ret ?? ret : '';
            const q = new URLSearchParams({ from: from.code || from.text.trim(), to: to.code || to.text.trim(), depart: d, adults: String(adults), cur: currency });
            if (r) q.set('return', r);
            router.push(`${pathname}?${q}`, { scroll: false });
        },
        [from, to, depart, ret, roundTrip, adults, currency, pathname, router],
    );

    const canSearch = from.text.trim().length >= 2 && to.text.trim().length >= 2 && YMD.test(depart) && (!roundTrip || (YMD.test(ret) && ret >= depart));

    const pickDate = (date: string) => {
        const shift = Math.round((Date.parse(date) - Date.parse(depart)) / 86_400_000);
        const newRet = roundTrip && ret ? addDays(ret, shift) : ret;
        setDepart(date);
        setRet(newRet);
        pushSearch({ depart: date, ret: newRet });
    };

    return (
        <div className="space-y-10">
            <form
                className="apple-glass-card space-y-5 rounded-[32px] p-5 md:p-8"
                onSubmit={(e) => {
                    e.preventDefault();
                    if (canSearch) pushSearch();
                }}
            >
                <div className="flex gap-2" role="radiogroup" aria-label="Trip type">
                    {[
                        { v: true, label: 'Round trip' },
                        { v: false, label: 'One way' },
                    ].map((o) => (
                        <button
                            key={o.label}
                            type="button"
                            role="radio"
                            aria-checked={roundTrip === o.v}
                            onClick={() => {
                                setRoundTrip(o.v);
                                if (o.v && !ret) setRet(addDays(depart, 7));
                            }}
                            className={cn(
                                'rounded-full border px-4 py-1.5 text-xs font-medium transition-colors',
                                roundTrip === o.v ? 'border-white/40 bg-white/10 text-white' : 'border-white/[0.1] text-slate-300 hover:border-white/25',
                            )}
                        >
                            {o.label}
                        </button>
                    ))}
                </div>

                <div className="grid items-end gap-3 md:grid-cols-[1fr_auto_1fr]">
                    <AirportInput kind="from" label="From" placeholder="City or airport, e.g. Helsinki" value={from} onChange={setFrom} />
                    <button
                        type="button"
                        aria-label="Swap origin and destination"
                        onClick={() => {
                            setFrom(to);
                            setTo(from);
                        }}
                        className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-white/[0.12] text-slate-300 hover:bg-white/[0.06] md:mb-1"
                    >
                        <ArrowLeftRight className="h-4 w-4" />
                    </button>
                    <AirportInput kind="to" label="To" placeholder="City or airport, e.g. Barcelona" value={to} onChange={setTo} />
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="space-y-1.5">
                        <label htmlFor="fs-depart" className="pl-1 font-mono text-xs uppercase text-slate-300">Depart</label>
                        <input
                            id="fs-depart"
                            type="date"
                            min={today()}
                            value={depart}
                            onChange={(e) => {
                                setDepart(e.target.value);
                                if (ret && e.target.value > ret) setRet(addDays(e.target.value, 7));
                            }}
                            className={fieldCls}
                        />
                    </div>
                    <div className="space-y-1.5">
                        <label htmlFor="fs-return" className="pl-1 font-mono text-xs uppercase text-slate-300">Return</label>
                        <input
                            id="fs-return"
                            type="date"
                            min={depart || today()}
                            value={roundTrip ? ret : ''}
                            disabled={!roundTrip}
                            onChange={(e) => setRet(e.target.value)}
                            className={cn(fieldCls, !roundTrip && 'opacity-40')}
                        />
                    </div>
                    <div className="space-y-1.5">
                        <label htmlFor="fs-adults" className="pl-1 font-mono text-xs uppercase text-slate-300">Travellers</label>
                        <select id="fs-adults" value={adults} onChange={(e) => setAdults(Number(e.target.value))} className={fieldCls}>
                            {Array.from({ length: 9 }, (_, i) => i + 1).map((n) => (
                                <option key={n} value={n}>
                                    {n} adult{n > 1 ? 's' : ''}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div className="space-y-1.5">
                        <label htmlFor="fs-cur" className="pl-1 font-mono text-xs uppercase text-slate-300">Currency</label>
                        <select id="fs-cur" value={currency} onChange={(e) => setCurrency(e.target.value)} className={fieldCls}>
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
                    {loading ? 'Comparing flights…' : 'Find the best flights'}
                </button>

                {error && <p className="rounded-2xl border border-rose-500/25 bg-rose-950/35 p-3.5 text-xs text-rose-200">{error}</p>}
            </form>

            <div ref={resultsRef} className="scroll-mt-28">
                {loading && !result && (
                    <div className="space-y-3" aria-busy="true">
                        {[0, 1, 2].map((i) => (
                            <div key={i} className="apple-glass-card h-28 animate-pulse rounded-2xl" />
                        ))}
                    </div>
                )}
                {result && (
                    <div className={cn('transition-opacity', loading && 'opacity-50')}>
                        <h2 className="mb-4 font-serif text-2xl font-bold text-white">
                            {result.query.originName} → {result.query.destinationName}
                        </h2>
                        <FlightResults
                            options={result.options}
                            analysis={result.analysis}
                            currency={result.query.currency}
                            adults={result.query.adults}
                            compare={result.compare}
                            warnings={result.meta.warnings}
                            departDate={result.query.departDate}
                            onPickDate={pickDate}
                        />
                    </div>
                )}
            </div>
        </div>
    );
}

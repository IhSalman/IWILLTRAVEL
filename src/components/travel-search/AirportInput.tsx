'use client';

/**
 * Airport / city picker for the flight search form. Searches the bundled
 * OurAirports list (/data/airports.json, ~250 KB, cached by the browser), so
 * typing costs no API calls. Free text still works: the server resolves it.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { PlaneTakeoff, PlaneLanding } from 'lucide-react';
import { cn } from '@/lib/utils';

interface Airport {
    iata: string;
    name: string;
    city: string;
    country: string;
    size: 1 | 2;
}

let airportsPromise: Promise<Airport[]> | null = null;
function loadAirports(): Promise<Airport[]> {
    if (!airportsPromise) {
        airportsPromise = fetch('/data/airports.json')
            .then((r) => r.json())
            .then((rows: [string, string, string, string, string, number, number, number][]) =>
                rows.map(([iata, , name, city, country, , , size]): Airport => ({ iata, name, city, country, size: size === 1 ? 1 : 2 })),
            )
            .catch((): Airport[] => {
                airportsPromise = null;
                return [];
            });
    }
    return airportsPromise!;
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

function search(list: Airport[], query: string): Airport[] {
    const q = fold(query);
    if (q.length < 2) return [];
    const exact = list.filter((a) => a.iata.toLowerCase() === q);
    const rest = list.filter((a) => !exact.includes(a) && (fold(a.city).startsWith(q) || fold(a.name).includes(q)));
    return [...exact, ...rest.sort((a, b) => a.size - b.size)].slice(0, 7);
}

export interface AirportValue {
    /** What the field shows. */
    text: string;
    /** IATA code once a suggestion was picked (or typed exactly). */
    code: string | null;
}

interface Props {
    value: AirportValue;
    onChange: (v: AirportValue) => void;
    placeholder: string;
    kind: 'from' | 'to';
    label: string;
}

export function AirportInput({ value, onChange, placeholder, kind, label }: Props) {
    const listId = useId();
    const inputId = useId();
    const [airports, setAirports] = useState<Airport[]>([]);
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(-1);
    const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        let alive = true;
        loadAirports().then((l) => alive && setAirports(l));
        return () => {
            alive = false;
        };
    }, []);

    const suggestions = useMemo(() => (value.code ? [] : search(airports, value.text)), [airports, value]);
    const Icon = kind === 'from' ? PlaneTakeoff : PlaneLanding;

    const pick = (a: Airport) => {
        onChange({ text: `${a.city} (${a.iata})`, code: a.iata });
        setOpen(false);
        setActive(-1);
    };

    return (
        <div className="relative space-y-1.5">
            <label htmlFor={inputId} className="pl-1 font-mono text-xs uppercase text-slate-300">
                {label}
            </label>
            <div className="relative">
                <Icon className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                    id={inputId}
                    role="combobox"
                    aria-expanded={open && suggestions.length > 0}
                    aria-controls={listId}
                    aria-autocomplete="list"
                    autoComplete="off"
                    value={value.text}
                    placeholder={placeholder}
                    onChange={(e) => {
                        const text = e.target.value;
                        const typedCode = /^[A-Za-z]{3}$/.test(text.trim()) ? text.trim().toUpperCase() : null;
                        onChange({ text, code: typedCode && airports.some((a) => a.iata === typedCode) ? typedCode : null });
                        setOpen(true);
                        setActive(-1);
                    }}
                    onFocus={() => setOpen(true)}
                    onBlur={() => {
                        blurTimer.current = setTimeout(() => setOpen(false), 150);
                    }}
                    onKeyDown={(e) => {
                        if (!open || !suggestions.length) return;
                        if (e.key === 'ArrowDown') {
                            e.preventDefault();
                            setActive((i) => Math.min(suggestions.length - 1, i + 1));
                        } else if (e.key === 'ArrowUp') {
                            e.preventDefault();
                            setActive((i) => Math.max(0, i - 1));
                        } else if (e.key === 'Enter' && active >= 0) {
                            e.preventDefault();
                            pick(suggestions[active]);
                        } else if (e.key === 'Escape') {
                            setOpen(false);
                        }
                    }}
                    className="h-12 w-full rounded-2xl border border-white/[0.1] bg-slate-950/65 pl-10 pr-3 text-sm font-medium text-white placeholder:text-slate-500 focus:outline-none focus-visible:ring-1 focus-visible:ring-white/[0.25]"
                />
            </div>
            {open && suggestions.length > 0 && (
                <ul
                    id={listId}
                    role="listbox"
                    className="absolute z-30 mt-1 w-full overflow-hidden rounded-2xl border border-white/[0.14] bg-slate-950 shadow-2xl"
                    onMouseDown={() => blurTimer.current && clearTimeout(blurTimer.current)}
                >
                    {suggestions.map((a, i) => (
                        <li key={a.iata} role="option" aria-selected={i === active}>
                            <button
                                type="button"
                                onClick={() => pick(a)}
                                className={cn('flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm', i === active ? 'bg-white/10' : 'hover:bg-white/[0.06]')}
                            >
                                <span className="w-10 shrink-0 font-mono text-xs font-semibold text-sky-300">{a.iata}</span>
                                <span className="min-w-0">
                                    <span className="block truncate text-white">{a.city}</span>
                                    <span className="block truncate text-[11px] text-slate-400">
                                        {a.name} · {a.country}
                                    </span>
                                </span>
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

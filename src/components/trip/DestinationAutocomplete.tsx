'use client';

/**
 * Destination picker backed by Google Places Autocomplete (cities, regions,
 * countries). Picking a suggestion pins the trip to an exact place ID, so the
 * planner never confuses Valencia (Spain) with Valencia (Venezuela).
 *
 * Typing without picking still works: the server resolves the text and asks
 * "Did you mean…?" when the name is ambiguous.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { MapPin, Check, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface DestinationSuggestion {
    placeId: string;
    label: string;
    mainText: string;
    secondaryText: string;
}

export interface PickedDestination {
    placeId: string;
    label: string;
    kind?: 'city' | 'region' | 'country';
}

interface Props {
    value: string;
    placeId: string | null;
    onTextChange: (text: string) => void;
    onPick: (picked: PickedDestination) => void;
    /** Enter with no suggestion highlighted. */
    onSubmit?: () => void;
    placeholder?: string;
    autoFocus?: boolean;
    className?: string;
    /** false: don't fetch suggestions for the value the field starts with (e.g. a search restored from the URL). */
    suggestOnMount?: boolean;
}

const newSession = () =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `s${Date.now()}${Math.random().toString(36).slice(2)}`;

const KIND_LABEL: Record<string, string> = { city: 'City', region: 'Region', country: 'Country' };

export function DestinationAutocomplete({ value, placeId, onTextChange, onPick, onSubmit, placeholder, autoFocus, className, suggestOnMount = true }: Props) {
    const listId = useId();
    const [suggestions, setSuggestions] = useState<DestinationSuggestion[]>([]);
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(-1);
    const [loading, setLoading] = useState(false);
    const [kind, setKind] = useState<string | null>(null);
    const session = useRef<string>(newSession());
    const skipNextFetch = useRef(false);
    // The starting value to leave alone when suggestOnMount is false (survives React strict-mode re-runs).
    const untouchedValue = useRef<string | null>(suggestOnMount ? null : value);
    const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Debounced suggestions while the traveller types (not after a pick).
    useEffect(() => {
        if (skipNextFetch.current) {
            skipNextFetch.current = false;
            return;
        }
        if (untouchedValue.current !== null) {
            if (value === untouchedValue.current) return;
            untouchedValue.current = null;
        }
        const q = value.trim();
        if (q.length < 2 || placeId) {
            setSuggestions([]);
            return;
        }
        const ctrl = new AbortController();
        const timer = setTimeout(async () => {
            setLoading(true);
            try {
                const res = await fetch(`/api/places/autocomplete?q=${encodeURIComponent(q)}&session=${session.current}`, { signal: ctrl.signal });
                const data = res.ok ? await res.json() : { suggestions: [] };
                setSuggestions(data.suggestions || []);
                setActive(-1);
                setOpen(true);
            } catch {
                // aborted or offline: keep the old list
            } finally {
                setLoading(false);
            }
        }, 250);
        return () => {
            clearTimeout(timer);
            ctrl.abort();
        };
    }, [value, placeId]);

    useEffect(() => {
        if (!placeId) setKind(null);
    }, [placeId]);

    const pick = async (s: DestinationSuggestion) => {
        skipNextFetch.current = true;
        setOpen(false);
        setSuggestions([]);
        onPick({ placeId: s.placeId, label: s.label });
        const token = session.current;
        session.current = newSession(); // a pick ends the billing session
        try {
            const res = await fetch(`/api/places/resolve?placeId=${encodeURIComponent(s.placeId)}&session=${token}`);
            if (res.ok) {
                const d = await res.json();
                setKind(d.kind || null);
                onPick({ placeId: d.placeId, label: d.label || s.label, kind: d.kind });
            }
        } catch {
            // the server resolves the place ID again when the trip is generated
        }
    };

    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (open && suggestions.length) {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActive((i) => (i + 1) % suggestions.length);
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActive((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
                return;
            }
            if (e.key === 'Enter' && active >= 0) {
                e.preventDefault();
                void pick(suggestions[active]);
                return;
            }
            if (e.key === 'Escape') {
                setOpen(false);
                return;
            }
        }
        if (e.key === 'Enter' && value.trim()) onSubmit?.();
    };

    const showList = open && suggestions.length > 0;

    return (
        <div className={cn('relative', className)}>
            <MapPin className="w-5 h-5 text-sky-300 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
                role="combobox"
                aria-expanded={showList}
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
                value={value}
                onChange={(e) => onTextChange(e.target.value)}
                onKeyDown={onKeyDown}
                onFocus={() => suggestions.length && setOpen(true)}
                onBlur={() => {
                    blurTimer.current = setTimeout(() => setOpen(false), 150);
                }}
                placeholder={placeholder}
                autoFocus={autoFocus}
                autoComplete="off"
                spellCheck={false}
                className="flex w-full text-base sm:text-lg py-4 pl-12 pr-11 border border-white/15 bg-[#0b0c0f]/75 text-white placeholder:text-slate-500 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sky-400/50 rounded-2xl shadow-inner"
            />
            <span className="absolute right-4 top-1/2 -translate-y-1/2" aria-hidden>
                {loading ? (
                    <Loader2 className="w-4 h-4 text-slate-400 animate-spin" />
                ) : placeId ? (
                    <Check className="w-4 h-4 text-emerald-300" />
                ) : null}
            </span>

            {showList && (
                <ul
                    id={listId}
                    role="listbox"
                    className="absolute z-30 mt-2 w-full overflow-hidden rounded-2xl border border-white/10 bg-[#0f1115] text-left shadow-2xl"
                    onMouseDown={() => blurTimer.current && clearTimeout(blurTimer.current)}
                >
                    {suggestions.map((s, i) => (
                        <li
                            key={s.placeId}
                            id={`${listId}-${i}`}
                            role="option"
                            aria-selected={i === active}
                            onMouseEnter={() => setActive(i)}
                            onClick={() => void pick(s)}
                            className={cn(
                                'flex cursor-pointer items-center gap-3 px-4 py-3 text-sm',
                                i === active ? 'bg-white/[0.07]' : 'hover:bg-white/[0.04]',
                            )}
                        >
                            <MapPin className="h-4 w-4 shrink-0 text-sky-300" />
                            <span className="min-w-0">
                                <span className="block truncate font-medium text-slate-100">{s.mainText}</span>
                                {s.secondaryText && <span className="block truncate text-xs text-slate-400">{s.secondaryText}</span>}
                            </span>
                        </li>
                    ))}
                    <li className="px-4 py-1.5 text-right text-[10px] text-slate-500" aria-hidden>
                        Powered by Google
                    </li>
                </ul>
            )}

            {placeId && (
                <p className="mt-2 text-xs text-emerald-300/90">
                    Verified destination{kind ? ` · ${KIND_LABEL[kind] || kind}` : ''}
                    {kind === 'country' || kind === 'region' ? ' · we plan only inside its borders' : ''}
                </p>
            )}
        </div>
    );
}

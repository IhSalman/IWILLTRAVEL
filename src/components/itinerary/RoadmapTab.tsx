'use client';

import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { Route, ExternalLink, Navigation, Utensils, Footprints, Car, TrainFront } from 'lucide-react';
import type { MapDayRoute, MapStop } from './RoadmapMap';
import { dayColor, dayRouteLinks, travelModeParam, type LatLngLike } from './route-links';

const RoadmapMap = dynamic(() => import('./RoadmapMap'), {
    ssr: false,
    loading: () => (
        <div className="w-full h-[62vh] min-h-[360px] max-h-[560px] flex items-center justify-center rounded-2xl border border-white/10">
            <div className="w-7 h-7 border-2 border-sky-400 border-t-transparent rounded-full animate-spin" />
        </div>
    ),
});

interface Props {
    itinerary: any;
    initialFocusedPoint?: { lat: number; lng: number; title?: string; day?: number } | null;
}

type Mode = 'WALK' | 'DRIVE' | 'TRANSIT';

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

function placeUrl(p: { title?: string; name?: string; label?: string; placeId?: string; googleMapsUri?: string | null; url?: string }) {
    if (p.googleMapsUri) return p.googleMapsUri;
    const name = p.title || p.name || p.label || '';
    if (p.placeId) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(name)}&query_place_id=${p.placeId}`;
    return p.url || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(name)}`;
}

function ModeIcon({ mode }: { mode?: string }) {
    if (mode === 'DRIVE') return <Car className="w-3 h-3" />;
    if (mode === 'TRANSIT') return <TrainFront className="w-3 h-3" />;
    return <Footprints className="w-3 h-3" />;
}

/** Build the map's stops and routes from an itinerary (new verified trips and older saved ones). */
export function mapDataFromItinerary(itinerary: any): { stops: MapStop[]; routes: MapDayRoute[]; dayModes: Record<number, Mode> } {
    const stops: MapStop[] = [];
    const routes: MapDayRoute[] = [];
    const dayModes: Record<number, Mode> = {};
    for (const day of itinerary?.days || []) {
        const tripMode: Mode = day?.route?.mode || (day?.activities || []).find((a: any) => a?.transitToNextMode)?.transitToNextMode || 'WALK';
        // A public-transport day whose legs are all short walks is walked (and gets one walking link).
        const storedLegs: any[] = (day?.route?.legs || []).filter(Boolean);
        const mode: Mode = storedLegs.length && storedLegs.every((l) => l.mode === 'WALK') ? 'WALK' : tripMode;
        dayModes[day.day] = mode;
        const acts = (day.activities || []).filter((a: any) => isNum(a?.lat) && isNum(a?.lng));
        acts.forEach((a: any, i: number) => {
            const prev = acts[i - 1];
            stops.push({
                key: `${day.day}-s-${i}`,
                day: day.day,
                seq: i + 1,
                kind: 'stop',
                lat: a.lat,
                lng: a.lng,
                title: a.title || 'Stop',
                time: a.time,
                subtitle: a.address,
                url: placeUrl(a),
                directionsUrl: prev
                    ? `https://www.google.com/maps/dir/?api=1&origin=${prev.lat},${prev.lng}&destination=${a.lat},${a.lng}&travelmode=${travelModeParam(mode)}`
                    : `https://www.google.com/maps/dir/?api=1&destination=${a.lat},${a.lng}&travelmode=${travelModeParam(mode)}`,
                rating: isNum(a.rating) && a.rating > 0 ? a.rating : undefined,
                verified: a?.verification?.status === 'verified',
            });
        });

        // Legs: stored routes first (same as the schedule), else straight lines.
        const stored: any[] = Array.isArray(day?.route?.legs) ? day.route.legs : [];
        const legs = acts.slice(0, -1).map((a: any, i: number) => {
            const b = acts[i + 1];
            const leg = stored.find((l) => l && l.fromPlaceId === a.placeId && l.toPlaceId === b.placeId);
            return {
                from: { lat: a.lat, lng: a.lng },
                to: { lat: b.lat, lng: b.lng },
                path: leg?.polyline,
                minutes: leg?.minutes ?? a.transitToNextMinutes,
                km: leg?.distanceKm ?? a.transitToNextKm,
            };
        });
        if (legs.length) routes.push({ day: day.day, mode, legs });

        for (const kind of ['lunch', 'dinner'] as const) {
            const m = day?.meals?.[kind];
            if (m && isNum(m.lat) && isNum(m.lng)) {
                stops.push({
                    key: `${day.day}-${kind}`,
                    day: day.day,
                    seq: 0,
                    kind,
                    lat: m.lat,
                    lng: m.lng,
                    title: m.name,
                    time: m.time,
                    subtitle: `${m.walkMinutes} min walk from ${m.anchorName}${m.openAtMealTime ? ' · open then' : ''}`,
                    url: placeUrl(m),
                    rating: isNum(m.rating) && m.rating > 0 ? m.rating : undefined,
                    verified: true,
                });
            }
        }
        if (!day?.meals) {
            (day?.dayResources?.whereToEat || []).forEach((r: any, i: number) => {
                if (isNum(r?.lat) && isNum(r?.lng)) {
                    stops.push({ key: `${day.day}-eat-${i}`, day: day.day, seq: 0, kind: 'lunch', lat: r.lat, lng: r.lng, title: r.label, url: placeUrl(r), rating: r.rating || undefined });
                }
            });
        }
        (day?.dayResources?.experiences || []).forEach((x: any, i: number) => {
            if (isNum(x?.lat) && isNum(x?.lng)) {
                stops.push({ key: `${day.day}-x-${i}`, day: day.day, seq: 0, kind: 'extra', lat: x.lat, lng: x.lng, title: x.label, url: placeUrl(x) });
            }
        });
    }
    return { stops, routes, dayModes };
}

export default function RoadmapTab({ itinerary, initialFocusedPoint = null }: Props) {
    const { stops, routes, dayModes } = useMemo(() => mapDataFromItinerary(itinerary), [itinerary]);
    const [selectedDay, setSelectedDay] = useState<number | null>(initialFocusedPoint?.day ?? null);
    const [focusedKey, setFocusedKey] = useState<string | null>(null);
    const [isMobile, setIsMobile] = useState(false);

    useEffect(() => {
        const mq = window.matchMedia('(max-width: 767px)');
        const update = () => setIsMobile(mq.matches);
        update();
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
    }, []);

    // Focus a stop passed in from the itinerary list ("Show on map").
    useEffect(() => {
        if (!initialFocusedPoint) return;
        const hit = stops.find((s) => Math.abs(s.lat - initialFocusedPoint.lat) < 1e-6 && Math.abs(s.lng - initialFocusedPoint.lng) < 1e-6);
        if (hit) {
            setSelectedDay(hit.day);
            setFocusedKey(hit.key);
        }
    }, [initialFocusedPoint, stops]);

    const stopPoints = stops.filter((s) => s.kind === 'stop');
    const days = Array.from(new Set(stopPoints.map((s) => s.day))).sort((a, b) => a - b);
    const totalStops = itinerary?.days?.reduce((n: number, d: any) => n + (d.activities?.length || 0), 0) || 0;
    const allLegs = routes.flatMap((r) => r.legs);
    const legsWithLine = allLegs.filter((l) => l.path).length;
    const totalMin = allLegs.reduce((n, l) => n + (l.minutes || 0), 0);
    const totalKm = allLegs.reduce((n, l) => n + (l.km || 0), 0);
    const shownDays = selectedDay ? [selectedDay] : days;

    return (
        <div className="space-y-4">
            <RoadmapMap stops={stops} routes={routes} selectedDay={selectedDay} onSelectDay={setSelectedDay} focusedKey={focusedKey} onFocus={setFocusedKey} />

            {stopPoints.length > 0 ? (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    <div className="apple-glass-card rounded-2xl p-5 space-y-2.5 text-xs">
                        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                            <Route className="w-4 h-4 text-sky-300" /> Route summary
                        </h3>
                        <div className="flex justify-between"><span className="text-slate-400">Stops on the map</span><span className="font-mono text-white">{stopPoints.length} / {totalStops}</span></div>
                        <div className="flex justify-between"><span className="text-slate-400">Travel between stops</span><span className="font-mono text-white">{totalMin ? `${totalMin} min · ${totalKm.toFixed(1)} km` : '—'}</span></div>
                        <div className="flex justify-between"><span className="text-slate-400">Legs with real route lines</span><span className="font-mono text-white">{legsWithLine} / {allLegs.length}</span></div>
                        <p className="text-[11px] text-slate-500 pt-1">Times and lines come from Google Maps in your chosen travel mode. Dashed lines are approximate.</p>
                    </div>

                    <div className="lg:col-span-2 apple-glass-card rounded-2xl p-4 sm:p-5">
                        <h3 className="text-sm font-semibold text-white flex items-center gap-2 mb-3">
                            <Navigation className="w-4 h-4 text-sky-300" /> Day by day
                        </h3>
                        <div className="space-y-3">
                            {shownDays.map((dayNum) => {
                                const dayObj = itinerary?.days?.find((d: any) => d.day === dayNum);
                                const dayStops = stopPoints.filter((s) => s.day === dayNum);
                                const meals = stops.filter((s) => s.day === dayNum && (s.kind === 'lunch' || s.kind === 'dinner'));
                                const legs = routes.find((r) => r.day === dayNum)?.legs || [];
                                const mode = dayModes[dayNum] || 'WALK';
                                const links = dayRouteLinks(dayStops as LatLngLike[], mode, isMobile);
                                return (
                                    <div key={dayNum} className={`p-3.5 rounded-xl border ${selectedDay === dayNum ? 'bg-sky-500/10 border-sky-400/40' : 'bg-[#0b0c0f]/60 border-white/[0.08]'}`}>
                                        <div className="flex items-start justify-between gap-2 mb-2.5 flex-wrap">
                                            <button type="button" onClick={() => setSelectedDay(selectedDay === dayNum ? null : dayNum)} className="text-left">
                                                <span className="text-xs font-bold text-white block">Day {dayNum}: {dayObj?.neighborhood || dayObj?.areaFocus || dayObj?.theme}</span>
                                                {dayObj?.weekday && <span className="text-[10px] text-slate-400 font-mono">{dayObj.weekday}{dayObj.date ? ` · ${dayObj.date}` : ''}</span>}
                                            </button>
                                            <div className="flex flex-wrap gap-1.5">
                                                {links.map((l) => (
                                                    <a key={l.href} href={l.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-sky-500/15 hover:bg-sky-500/25 border border-sky-400/30 text-[11px] font-semibold text-sky-300">
                                                        {l.label} <ExternalLink className="w-3 h-3" />
                                                    </a>
                                                ))}
                                            </div>
                                        </div>
                                        <ol className="space-y-1">
                                            {dayStops.map((s, i) => (
                                                <li key={s.key}>
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setSelectedDay(dayNum);
                                                            setFocusedKey(s.key);
                                                        }}
                                                        className={`w-full flex items-center gap-2 text-left text-xs px-2.5 py-2 rounded-lg border transition-all ${
                                                            focusedKey === s.key ? 'bg-sky-500/20 border-sky-400/50 text-white' : 'bg-white/[0.03] border-white/[0.06] text-slate-200 hover:border-white/20'
                                                        }`}
                                                    >
                                                        <span className="w-5 h-5 shrink-0 rounded-full text-[10px] font-bold text-white flex items-center justify-center" style={{ background: dayColor(dayNum) }}>
                                                            {s.seq}
                                                        </span>
                                                        <span className="truncate flex-1">{s.title}</span>
                                                        {s.time && <span className="text-[10px] text-slate-400 font-mono shrink-0">{s.time.split(' - ')[0]}</span>}
                                                    </button>
                                                    {i < dayStops.length - 1 && legs[i] && (legs[i].minutes || legs[i].km) ? (
                                                        <div className="flex items-center gap-1.5 pl-9 py-0.5 text-[10px] text-slate-400">
                                                            <ModeIcon mode={mode} />
                                                            {legs[i].minutes ? `${legs[i].minutes} min` : ''}
                                                            {legs[i].km ? ` · ${legs[i].km} km` : ''}
                                                            {!legs[i].path && <span className="text-slate-500">(approx.)</span>}
                                                        </div>
                                                    ) : null}
                                                </li>
                                            ))}
                                        </ol>
                                        {meals.length > 0 && (
                                            <div className="flex flex-wrap gap-1.5 mt-2 pt-2 border-t border-white/[0.06]">
                                                {meals.map((m) => (
                                                    <button
                                                        key={m.key}
                                                        type="button"
                                                        onClick={() => {
                                                            setSelectedDay(dayNum);
                                                            setFocusedKey(m.key);
                                                        }}
                                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-orange-500/10 border border-orange-400/25 text-[11px] text-orange-200"
                                                    >
                                                        <Utensils className="w-3 h-3" /> {m.kind === 'lunch' ? 'Lunch' : 'Dinner'}: {m.title}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            ) : (
                <div className="apple-glass-card rounded-2xl p-8 text-center">
                    <Route className="w-10 h-10 text-slate-500 mx-auto mb-3" />
                    <p className="text-sm text-slate-300">No mapped stops for this trip</p>
                </div>
            )}
        </div>
    );
}

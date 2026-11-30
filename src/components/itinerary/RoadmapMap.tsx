'use client';

/**
 * Trip route map (Google Maps JavaScript API).
 *
 * Draws the routes stored with the itinerary — the same routes the travel
 * times were computed from, in the trip's travel mode — instead of asking
 * Google for new (driving) directions in the browser. That makes the map
 * consistent with the plan, cheaper, and free of stale-route races.
 * Legs without a stored route are drawn as dashed straight lines.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigation, Maximize2, Minimize2, Layers, Route, MapPin, LocateFixed } from 'lucide-react';
import { dayColor } from './route-links';

const GOOGLE_MAPS_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_EMBED_KEY || '';
const MAP_ID = process.env.NEXT_PUBLIC_GOOGLE_MAP_ID || '';

export type MapStopKind = 'stop' | 'lunch' | 'dinner' | 'extra';

export interface MapStop {
    key: string;
    day: number;
    /** Stop number within its day (matches the list); 0 for meals/extras. */
    seq: number;
    kind: MapStopKind;
    lat: number;
    lng: number;
    title: string;
    time?: string;
    subtitle?: string;
    url: string;
    directionsUrl?: string;
    rating?: number;
    verified?: boolean;
}

export interface MapLeg {
    from: { lat: number; lng: number };
    to: { lat: number; lng: number };
    /** Encoded polyline (Google format); missing → dashed straight line. */
    path?: string;
    minutes?: number;
    km?: number;
}

export interface MapDayRoute {
    day: number;
    mode: 'WALK' | 'DRIVE' | 'TRANSIT';
    legs: MapLeg[];
}

interface Props {
    stops: MapStop[];
    routes: MapDayRoute[];
    selectedDay: number | null;
    onSelectDay: (day: number | null) => void;
    focusedKey?: string | null;
    onFocus?: (key: string) => void;
}

declare global {
    interface Window {
        google: any;
        __iwtMapsLoading?: Promise<void>;
    }
}

function loadGoogleMaps(apiKey: string): Promise<void> {
    if (typeof window === 'undefined') return Promise.resolve();
    if (window.google?.maps?.geometry) return Promise.resolve();
    if (window.__iwtMapsLoading) return window.__iwtMapsLoading;
    window.__iwtMapsLoading = new Promise((resolve, reject) => {
        const cb = `__iwtMapsReady${Date.now()}`;
        (window as any)[cb] = () => resolve();
        const script = document.createElement('script');
        script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&callback=${cb}&libraries=geometry,marker&loading=async`;
        script.async = true;
        script.onerror = () => reject(new Error('Google Maps failed to load'));
        document.head.appendChild(script);
    });
    return window.__iwtMapsLoading;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function pinSvg(stop: MapStop): string {
    const color = stop.kind === 'stop' ? dayColor(stop.day) : stop.kind === 'extra' ? '#a78bfa' : '#ea580c';
    const label = stop.kind === 'stop' ? String(stop.seq) : stop.kind === 'extra' ? '✦' : '🍴';
    const size = stop.kind === 'stop' ? 30 : 24;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size + 8}" viewBox="0 0 30 38">
<path d="M15 37s12-12.6 12-22A12 12 0 0 0 3 15c0 9.4 12 22 12 22z" fill="${color}" stroke="white" stroke-width="2"/>
<text x="15" y="19.5" text-anchor="middle" font-family="Arial,sans-serif" font-size="${label.length > 1 ? 10 : 12}" font-weight="700" fill="white">${label}</text>
</svg>`;
}

export default function RoadmapMap({ stops, routes, selectedDay, onSelectDay, focusedKey, onFocus }: Props) {
    const container = useRef<HTMLDivElement>(null);
    const mapRef = useRef<any>(null);
    const overlays = useRef<any[]>([]);
    const markerByKey = useRef<Map<string, any>>(new Map());
    const infoRef = useRef<any>(null);
    const meRef = useRef<any>(null);
    const [ready, setReady] = useState(false);
    const [failed, setFailed] = useState(false);
    const [fullscreen, setFullscreen] = useState(false);
    const [mapType, setMapType] = useState<'roadmap' | 'satellite'>('roadmap');
    const [showLegend, setShowLegend] = useState(false);

    const days = useMemo(() => Array.from(new Set(stops.filter((s) => s.kind === 'stop').map((s) => s.day))).sort((a, b) => a - b), [stops]);

    // Init once
    useEffect(() => {
        let cancelled = false;
        if (!GOOGLE_MAPS_KEY || !container.current) return;
        loadGoogleMaps(GOOGLE_MAPS_KEY)
            .then(() => {
                if (cancelled || !container.current || mapRef.current) return;
                const g = window.google;
                const first = stops[0];
                mapRef.current = new g.maps.Map(container.current, {
                    center: first ? { lat: first.lat, lng: first.lng } : { lat: 0, lng: 0 },
                    zoom: 13,
                    ...(MAP_ID ? { mapId: MAP_ID } : {}),
                    mapTypeControl: false,
                    streetViewControl: false,
                    fullscreenControl: false,
                    clickableIcons: false,
                    gestureHandling: 'greedy',
                });
                infoRef.current = new g.maps.InfoWindow();
                setReady(true);
            })
            .catch(() => setFailed(true));
        return () => {
            cancelled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Draw (synchronously: nothing async can paint an old day's route after a switch)
    useEffect(() => {
        if (!ready) return;
        const g = window.google;
        const map = mapRef.current;
        overlays.current.forEach((o) => (o.setMap ? o.setMap(null) : (o.map = null)));
        overlays.current = [];
        markerByKey.current.clear();

        const visibleDays = selectedDay ? [selectedDay] : days;
        const bounds = new g.maps.LatLngBounds();

        for (const r of routes.filter((x) => visibleDays.includes(x.day))) {
            const color = dayColor(r.day);
            for (const leg of r.legs) {
                const decoded = leg.path ? g.maps.geometry.encoding.decodePath(leg.path) : null;
                const line = new g.maps.Polyline({
                    path: decoded && decoded.length > 1 ? decoded : [leg.from, leg.to],
                    strokeColor: color,
                    strokeOpacity: decoded ? 0.9 : 0,
                    strokeWeight: selectedDay ? 5 : 4,
                    icons: decoded
                        ? []
                        : [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: 0.8, scale: 3, strokeColor: color }, offset: '0', repeat: '12px' }],
                    map,
                    zIndex: 1,
                });
                overlays.current.push(line);
                (decoded || [leg.from, leg.to]).forEach((p: any) => bounds.extend(p));
            }
        }

        for (const stop of stops.filter((s) => visibleDays.includes(s.day))) {
            const icon = { url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(pinSvg(stop))}`, anchor: new g.maps.Point(15, 37) };
            const marker = new g.maps.Marker({ position: { lat: stop.lat, lng: stop.lng }, map, icon, title: stop.title, zIndex: stop.kind === 'stop' ? 10 : 5 });
            marker.addListener('click', () => {
                openInfo(stop, marker);
                onFocus?.(stop.key);
            });
            overlays.current.push(marker);
            markerByKey.current.set(stop.key, marker);
            bounds.extend({ lat: stop.lat, lng: stop.lng });
        }

        if (!bounds.isEmpty()) {
            map.fitBounds(bounds, 48);
            g.maps.event.addListenerOnce(map, 'idle', () => map.getZoom() > 17 && map.setZoom(17));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ready, stops, routes, selectedDay, days]);

    function openInfo(stop: MapStop, marker: any) {
        const label =
            stop.kind === 'stop' ? `Day ${stop.day} · Stop ${stop.seq}` : stop.kind === 'extra' ? `Day ${stop.day} · Nearby extra` : `Day ${stop.day} · ${stop.kind === 'lunch' ? 'Lunch' : 'Dinner'}`;
        const html = `<div style="font-family:system-ui,sans-serif;max-width:240px;padding:2px">
<div style="font-size:11px;color:#6b7280;margin-bottom:4px">${escapeHtml(label)}${stop.time ? ` · ${escapeHtml(stop.time)}` : ''}</div>
<div style="font-size:14px;font-weight:700;color:#111827;margin-bottom:4px">${escapeHtml(stop.title)}</div>
${stop.subtitle ? `<div style="font-size:12px;color:#4b5563;margin-bottom:6px">${escapeHtml(stop.subtitle)}</div>` : ''}
${stop.rating ? `<div style="font-size:12px;color:#b45309;margin-bottom:6px">★ ${stop.rating.toFixed(1)}${stop.verified ? ' · <span style="color:#047857">Verified on Google Maps</span>' : ''}</div>` : ''}
<div style="display:flex;gap:6px">
<a href="${escapeHtml(stop.url)}" target="_blank" rel="noreferrer" style="flex:1;text-align:center;padding:7px 8px;border-radius:8px;background:#eff6ff;color:#1d4ed8;font-size:12px;font-weight:600;text-decoration:none">Open in Maps</a>
${stop.directionsUrl ? `<a href="${escapeHtml(stop.directionsUrl)}" target="_blank" rel="noreferrer" style="flex:1;text-align:center;padding:7px 8px;border-radius:8px;background:#f3f4f6;color:#111827;font-size:12px;font-weight:600;text-decoration:none">Directions</a>` : ''}
</div></div>`;
        infoRef.current.setContent(html);
        infoRef.current.open({ map: mapRef.current, anchor: marker });
    }

    // Focus from the list
    useEffect(() => {
        if (!ready || !focusedKey) return;
        const stop = stops.find((s) => s.key === focusedKey);
        const marker = markerByKey.current.get(focusedKey);
        if (!stop) return;
        mapRef.current.panTo({ lat: stop.lat, lng: stop.lng });
        if (mapRef.current.getZoom() < 15) mapRef.current.setZoom(15);
        if (marker) openInfo(stop, marker);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ready, focusedKey]);

    useEffect(() => {
        if (ready) mapRef.current.setMapTypeId(mapType);
    }, [ready, mapType]);

    // Keep the page from scrolling behind the full-screen map.
    useEffect(() => {
        if (!fullscreen) return;
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => {
            document.body.style.overflow = prev;
        };
    }, [fullscreen]);

    useEffect(() => {
        if (ready) window.google.maps.event.trigger(mapRef.current, 'resize');
    }, [ready, fullscreen]);

    const locateMe = () => {
        if (!navigator.geolocation || !ready) return;
        navigator.geolocation.getCurrentPosition(
            (pos) => {
                const g = window.google;
                const here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
                if (meRef.current) meRef.current.setMap(null);
                meRef.current = new g.maps.Marker({
                    position: here,
                    map: mapRef.current,
                    title: 'You are here',
                    icon: { path: g.maps.SymbolPath.CIRCLE, scale: 8, fillColor: '#2563eb', fillOpacity: 1, strokeColor: 'white', strokeWeight: 3 },
                    zIndex: 20,
                });
                mapRef.current.panTo(here);
            },
            () => undefined,
            { enableHighAccuracy: true, timeout: 10000 },
        );
    };

    if (!GOOGLE_MAPS_KEY || failed) {
        return (
            <div className="w-full h-72 flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/15 gap-2 text-center px-4">
                <MapPin className="w-7 h-7 text-slate-500" />
                <p className="text-sm text-slate-300">{failed ? 'The map could not load.' : 'Map not configured'}</p>
                <p className="text-xs text-slate-500">Use the "Open in Google Maps" links below for each day.</p>
            </div>
        );
    }
    if (!stops.length) {
        return (
            <div className="w-full h-72 flex flex-col items-center justify-center rounded-2xl border border-dashed border-white/15 gap-2">
                <Route className="w-7 h-7 text-slate-500" />
                <p className="text-sm text-slate-300">No mapped stops for this trip yet</p>
            </div>
        );
    }

    const chip = (active: boolean) =>
        `shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold border transition-all ${active ? 'text-white border-transparent' : 'bg-white/[0.04] text-slate-300 border-white/10 hover:border-white/25'}`;

    return (
        <div className={fullscreen ? 'fixed inset-0 z-50 flex flex-col bg-[#0b0c0f]' : 'flex flex-col rounded-2xl overflow-hidden border border-white/10'}>
            <div className="flex items-center gap-2 px-3 py-2 bg-[#0f1115] border-b border-white/10">
                <Navigation className="w-4 h-4 text-sky-300 shrink-0" />
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar flex-1" role="tablist" aria-label="Choose a day">
                    <button type="button" role="tab" aria-selected={selectedDay === null} onClick={() => onSelectDay(null)} className={chip(selectedDay === null)} style={selectedDay === null ? { background: '#334155' } : {}}>
                        All days
                    </button>
                    {days.map((d) => (
                        <button
                            key={d}
                            type="button"
                            role="tab"
                            aria-selected={selectedDay === d}
                            onClick={() => onSelectDay(selectedDay === d ? null : d)}
                            className={chip(selectedDay === d)}
                            style={selectedDay === d ? { background: dayColor(d) } : {}}
                        >
                            Day {d}
                        </button>
                    ))}
                </div>
                <button type="button" onClick={() => setMapType((t) => (t === 'roadmap' ? 'satellite' : 'roadmap'))} className="shrink-0 p-2 rounded-lg bg-white/[0.06] text-slate-200 hover:bg-white/[0.12]" title="Map / satellite" aria-label="Switch map or satellite view">
                    <Layers className="w-4 h-4" />
                </button>
                <button type="button" onClick={locateMe} className="shrink-0 p-2 rounded-lg bg-white/[0.06] text-slate-200 hover:bg-white/[0.12]" title="Show my location" aria-label="Show my location">
                    <LocateFixed className="w-4 h-4" />
                </button>
                <button type="button" onClick={() => setFullscreen((f) => !f)} className="shrink-0 p-2 rounded-lg bg-white/[0.06] text-slate-200 hover:bg-white/[0.12]" title={fullscreen ? 'Exit full screen' : 'Full screen'} aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}>
                    {fullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                </button>
            </div>

            <div className={`relative ${fullscreen ? 'flex-1' : 'h-[62vh] min-h-[360px] max-h-[560px]'}`}>
                <div ref={container} className="absolute inset-0" />
                {!ready && (
                    <div className="absolute inset-0 flex items-center justify-center bg-[#0b0c0f]/70">
                        <div className="w-7 h-7 border-2 border-sky-400 border-t-transparent rounded-full animate-spin" />
                    </div>
                )}
                {ready && (
                    <div className="absolute bottom-3 left-3">
                        <button type="button" onClick={() => setShowLegend((v) => !v)} className="px-2.5 py-1.5 rounded-lg bg-white/95 text-[11px] font-semibold text-slate-800 shadow" aria-expanded={showLegend}>
                            Legend
                        </button>
                        {showLegend && (
                            <div className="mt-2 p-3 rounded-xl bg-white/95 shadow text-[11px] text-slate-700 space-y-1.5 max-h-56 overflow-y-auto">
                                {days.map((d) => (
                                    <div key={d} className="flex items-center gap-2">
                                        <span className="w-3 h-3 rounded-full" style={{ background: dayColor(d) }} /> Day {d}
                                    </div>
                                ))}
                                <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-full bg-[#ea580c]" /> Lunch / dinner</div>
                                <div className="flex items-center gap-2"><span className="w-3 h-3 rounded-full bg-[#a78bfa]" /> Nearby extras</div>
                                <div className="flex items-center gap-2"><span className="w-5 border-t-2 border-dashed border-slate-500" /> Approximate (no route found)</div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
}

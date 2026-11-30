/**
 * Google Maps links for a day's route, in the trip's travel mode.
 *
 * Google Maps URLs allow up to 9 waypoints (3 in mobile browsers) and none at
 * all for public transport, so longer days are split into parts that share
 * their end stops. Pure functions, unit-tested in route-links.test.ts.
 */
export interface LatLngLike {
    lat: number;
    lng: number;
    seq?: number;
}

export interface RouteLink {
    href: string;
    label: string;
}

const DAY_COLORS = ['#4f46e5', '#e8853a', '#16a34a', '#dc2626', '#0284c7', '#9333ea', '#db2777', '#0d9488', '#ca8a04', '#65a30d'];
export const dayColor = (day: number) => DAY_COLORS[(Math.max(1, day) - 1) % DAY_COLORS.length];

export function travelModeParam(mode?: string): 'walking' | 'driving' | 'transit' {
    if (mode === 'DRIVE') return 'driving';
    if (mode === 'TRANSIT') return 'transit';
    return 'walking';
}

const coord = (p: LatLngLike) => `${p.lat},${p.lng}`;

export function dayRouteLinks(stops: LatLngLike[], mode: string, isMobile: boolean): RouteLink[] {
    if (stops.length === 0) return [];
    if (stops.length === 1) {
        return [{ href: `https://www.google.com/maps/search/?api=1&query=${coord(stops[0])}`, label: 'Open in Google Maps' }];
    }
    const travelmode = travelModeParam(mode);
    const maxWaypoints = mode === 'TRANSIT' ? 0 : isMobile ? 3 : 9;
    const size = maxWaypoints + 2;
    const parts: LatLngLike[][] = [];
    for (let start = 0; start < stops.length - 1; start += size - 1) parts.push(stops.slice(start, start + size));

    return parts.map((part, i) => {
        const first = part[0];
        const last = part[part.length - 1];
        const waypoints = part.slice(1, -1).map(coord).join('|');
        const href = `https://www.google.com/maps/dir/?api=1&origin=${coord(first)}&destination=${coord(last)}${
            waypoints ? `&waypoints=${encodeURIComponent(waypoints)}` : ''
        }&travelmode=${travelmode}`;
        const a = first.seq ?? parts.slice(0, i).reduce((n, p) => n + p.length - 1, 0) + 1;
        const b = last.seq ?? a + part.length - 1;
        return { href, label: parts.length === 1 ? 'Open day in Google Maps' : `Stops ${a}–${b}` };
    });
}

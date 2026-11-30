/** Display helpers shared by the analysis text and the result cards (pure). */

export function formatMoney(amount: number, currency: string): string {
    try {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);
    } catch {
        return `${Math.round(amount)} ${currency}`;
    }
}

export function formatDuration(min: number | null | undefined): string {
    if (min == null || !(min > 0)) return '';
    const h = Math.floor(min / 60);
    const m = Math.round(min % 60);
    return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
}

export function stopsLabel(n: number): string {
    return n === 0 ? 'Direct' : n === 1 ? '1 stop' : `${n} stops`;
}

/** "07:25" from a local ISO time like 2026-12-15T07:25:00+02:00 (no timezone shifting). */
export function localTime(iso: string | null | undefined): string {
    const m = iso ? /T(\d{2}):(\d{2})/.exec(iso) : null;
    return m ? `${m[1]}:${m[2]}` : '';
}

/** "Tue 15 Dec" from YYYY-MM-DD (or a full ISO time). */
export function shortDate(ymd: string): string {
    const d = new Date(`${ymd.slice(0, 10)}T12:00:00Z`);
    if (Number.isNaN(d.getTime())) return ymd;
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

export function nightsBetween(checkIn: string, checkOut: string): number {
    const n = Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000);
    return Number.isFinite(n) && n > 0 ? n : 1;
}

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
    const R = 6371;
    const dLat = ((b.lat - a.lat) * Math.PI) / 180;
    const dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
}

export function median(values: number[]): number | null {
    if (!values.length) return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

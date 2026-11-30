/**
 * Tiny in-memory sliding-window limiter for cheap, high-frequency endpoints
 * (destination autocomplete/resolve). Per server instance, so it is a cost
 * guard against a single noisy client, not a hard global quota.
 */
import { getClientIp, sha256 } from '@/lib/analytics/hash';

const hits = new Map<string, number[]>();

export function allowRequest(key: string, limit: number, windowMs: number, now = Date.now()): boolean {
    const recent = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
        hits.set(key, recent);
        return false;
    }
    recent.push(now);
    hits.set(key, recent);
    // Keep the map from growing without bound on long-lived instances.
    if (hits.size > 5000) {
        hits.forEach((ts, k) => {
            if (!ts.some((t) => now - t < windowMs)) hits.delete(k);
        });
    }
    return true;
}

/** Limit per client IP (hashed, never stored). */
export function allowIp(headers: { get(name: string): string | null }, bucket: string, limit: number, windowMs = 60_000): boolean {
    return allowRequest(`${bucket}:${sha256(getClientIp(headers), 16)}`, limit, windowMs);
}

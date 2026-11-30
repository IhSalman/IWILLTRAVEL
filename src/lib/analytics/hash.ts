/**
 * Privacy-preserving visitor identifiers. The raw IP is never stored:
 * it is only mixed into a salted SHA-256 and discarded.
 */
import crypto from 'node:crypto';

type HeaderSource = { get(name: string): string | null };

export function getClientIp(h: HeaderSource): string {
    return (
        h.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        h.get('x-real-ip') ||
        'unknown'
    );
}

export function sha256(input: string, length = 32): string {
    return crypto.createHash('sha256').update(input).digest('hex').slice(0, length);
}

/**
 * Cookieless visitor id: changes every UTC day, so a visitor can be counted
 * as unique within a day but cannot be followed across days.
 */
export function dailyVisitorHash(h: HeaderSource, now = new Date()): string {
    const salt = process.env.ANALYTICS_SALT || process.env.GUEST_IP_SALT || 'iwilltravel-analytics';
    const day = now.toISOString().slice(0, 10);
    const ua = h.get('user-agent') || '';
    return sha256(`${salt}:${day}:${getClientIp(h)}:${ua}`);
}

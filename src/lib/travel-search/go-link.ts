/**
 * Affiliate click-outs (server only).
 *
 * Every "Book" button points at /api/go with a signed target URL. The route
 * checks the signature and the host allowlist, logs the click, then turns the
 * plain brand URL into a Travelpayouts partner link:
 *   - Aviasales: the marker is a plain query parameter (no API call).
 *   - Booking.com / Agoda / Trip.com: Travelpayouts Partner Links API
 *     (POST /links/v1/create), cached per URL. Needs TRAVELPAYOUTS_TOKEN + TRAVELPAYOUTS_TRS
 *     and an approved programme for that brand; otherwise the plain URL is used.
 */
import crypto from 'node:crypto';
import { cached, DAY_MS } from '@/utils/cache';
import { BRAND_LABEL, brandForUrl } from './affiliate';
import type { Brand, PartnerLink, Surface } from './types';

const SURFACES: Surface[] = ['flight-search', 'hotel-search', 'trip-flights', 'trip-hotels', 'radar', 'app'];

export const isSurface = (s: string | null | undefined): s is Surface => !!s && (SURFACES as string[]).includes(s);

function secret(): string {
    const explicit = process.env.AFFILIATE_LINK_SECRET;
    if (explicit) return explicit;
    // Fall back to a key derived from another server secret, so links still verify
    // across serverless instances when AFFILIATE_LINK_SECRET is not set.
    const base = process.env.SUPABASE_SERVICE_ROLE_KEY || 'dev-only-affiliate-secret';
    return crypto.createHash('sha256').update(`go-link:${base}`).digest('hex');
}

export function signGo(url: string, surface: string): string {
    return crypto.createHmac('sha256', secret()).update(`${url}\n${surface}`).digest('hex').slice(0, 24);
}

export function verifyGo(url: string, surface: string, sig: string): boolean {
    if (!/^[0-9a-f]{24}$/.test(sig)) return false;
    const expected = Buffer.from(signGo(url, surface));
    const given = Buffer.from(sig);
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/** Signed relative /api/go link for a brand URL. */
export function goLink(url: string, surface: Surface): string {
    const q = new URLSearchParams({ u: url, s: surface, sig: signGo(url, surface) });
    return `/api/go?${q}`;
}

/** PartnerLink for a brand URL, or null when the host is not an allowed partner. */
export function partnerLink(url: string, surface: Surface): PartnerLink | null {
    const brand = brandForUrl(url);
    if (!brand) return null;
    return { brand, label: BRAND_LABEL[brand], goUrl: goLink(url, surface) };
}

const marker = () => (process.env.TRAVELPAYOUTS_MARKER || '').trim();

function withAviasalesMarker(url: string, subId: string): string | null {
    const m = marker();
    if (!m) return null;
    const u = new URL(url);
    u.searchParams.set('marker', `${m}.${subId}`);
    return u.toString();
}

async function createPartnerLink(url: string, subId: string): Promise<string | null> {
    const token = process.env.TRAVELPAYOUTS_TOKEN;
    const trs = process.env.TRAVELPAYOUTS_TRS;
    const m = marker();
    if (!token || !trs || !m) return null;
    try {
        const res = await fetch('https://api.travelpayouts.com/links/v1/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Access-Token': token },
            body: JSON.stringify({
                trs: Number(trs),
                marker: Number(m),
                shorten: false,
                links: [{ url, sub_id: subId }],
            }),
            signal: AbortSignal.timeout(3500),
        });
        if (!res.ok) {
            console.warn('[go-link] partner link API responded', res.status);
            return null;
        }
        const data: any = await res.json();
        const links: any[] = data?.result?.links || data?.links || [];
        const partner = links[0]?.partner_url;
        if (typeof partner === 'string' && partner.startsWith('https://')) return partner;
        console.warn('[go-link] no partner link:', links[0]?.code || links[0]?.message || 'unknown');
        return null;
    } catch (err: any) {
        console.warn('[go-link] partner link API error:', err?.message || err);
        return null;
    }
}

/**
 * The URL to send the traveller to. `affiliate` is false when no marker could be
 * attached (missing setup or brand programme not approved yet).
 */
export async function resolvePartnerUrl(url: string, brand: Brand, surface: Surface): Promise<{ url: string; affiliate: boolean }> {
    if (brand === 'aviasales') {
        const out = withAviasalesMarker(url, surface);
        return out ? { url: out, affiliate: true } : { url, affiliate: false };
    }
    const key = `tplink:v1:${crypto.createHash('sha256').update(`${url}|${surface}`).digest('hex').slice(0, 40)}`;
    const partner = await cached(key, 30 * DAY_MS, () => createPartnerLink(url, surface));
    return partner ? { url: partner, affiliate: true } : { url, affiliate: false };
}

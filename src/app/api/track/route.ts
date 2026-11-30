/**
 * POST /api/track — first-party page-view collector (see SiteTracker.tsx).
 *
 * Two message kinds, sent with navigator.sendBeacon:
 *   { t: 'view',  id, path, ref?, w?, utm? }  → insert a page_views row
 *   { t: 'leave', id, d }                     → set duration_ms on that row
 *
 * No cookies are set. Visitors are identified by a salted hash that rotates
 * every UTC day; the raw IP is never stored. Bots are dropped.
 */
import { NextRequest, after } from 'next/server';
import { createAdminClient } from '@/utils/supabase/admin';
import { createClient } from '@/utils/supabase/server';
import { dailyVisitorHash } from '@/lib/analytics/hash';
import { isBot, parseUA } from '@/lib/analytics/ua';
import { routing } from '@/i18n/routing';

export const runtime = 'nodejs';

const MAX_BODY = 2048;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTM_KEYS = ['source', 'medium', 'campaign', 'term', 'content'] as const;

const noContent = () => new Response(null, { status: 204 });

function str(v: unknown, max: number): string | null {
    if (typeof v !== 'string') return null;
    const s = v.trim();
    return s ? s.slice(0, max) : null;
}

function header(req: NextRequest, name: string): string | null {
    const v = req.headers.get(name);
    if (!v) return null;
    try { return decodeURIComponent(v); } catch { return v; }
}

function splitLocale(path: string): { locale: string | null; path: string } {
    const seg = path.split('/')[1];
    if ((routing.locales as readonly string[]).includes(seg)) {
        return { locale: seg, path: path.slice(seg.length + 1) || '/' };
    }
    return { locale: null, path };
}

export async function POST(req: NextRequest) {
    const raw = await req.text();
    if (!raw || raw.length > MAX_BODY) return noContent();

    let body: Record<string, unknown>;
    try { body = JSON.parse(raw); } catch { return noContent(); }

    const id = str(body.id, 36);
    if (!id || !UUID_RE.test(id)) return noContent();

    const ua = req.headers.get('user-agent');
    if (isBot(ua)) return noContent();

    if (body.t === 'leave') {
        const d = Number(body.d);
        if (!Number.isFinite(d) || d < 0) return noContent();
        const duration = Math.min(Math.round(d), 6 * 60 * 60 * 1000);
        after(async () => {
            const { error } = await createAdminClient()
                .from('page_views')
                .update({ duration_ms: duration })
                .eq('id', id)
                .is('duration_ms', null);
            if (error) console.error('[track] duration update failed:', error.message);
        });
        return noContent();
    }

    if (body.t !== 'view') return noContent();

    const rawPath = str(body.path, 512);
    if (!rawPath || !rawPath.startsWith('/')) return noContent();
    const { locale, path } = splitLocale(rawPath.split('?')[0]);
    if (path.startsWith('/admin')) return noContent();

    // External referrers only; internal navigations count as no referrer.
    let referrer_host: string | null = null;
    let referrer_path: string | null = null;
    const ref = str(body.ref, 512);
    if (ref) {
        try {
            const u = new URL(ref);
            const ownHost = req.headers.get('host')?.split(':')[0];
            const refHost = u.hostname.replace(/^www\./, '');
            if (refHost && refHost !== ownHost?.replace(/^www\./, '')) {
                referrer_host = refHost;
                referrer_path = u.pathname.slice(0, 256);
            }
        } catch { /* ignore malformed referrer */ }
    }

    const utm = (body.utm && typeof body.utm === 'object') ? body.utm as Record<string, unknown> : {};
    const { browser, os, device } = parseUA(ua || '');
    const w = Number(body.w);

    const row = {
        id,
        visitor_hash: dailyVisitorHash(req.headers),
        path,
        locale,
        referrer_host,
        referrer_path,
        ...Object.fromEntries(UTM_KEYS.map((k) => [`utm_${k}`, str(utm[k], 128)])),
        country: header(req, 'x-vercel-ip-country') || header(req, 'cf-ipcountry'),
        region: header(req, 'x-vercel-ip-country-region'),
        city: header(req, 'x-vercel-ip-city'),
        device_type: device,
        browser,
        os,
        screen_w: Number.isFinite(w) && w > 0 && w < 10000 ? Math.round(w) : null,
        user_id: null as string | null,
    };

    // Only touch Supabase auth when an auth cookie is present.
    const hasSession = req.cookies.getAll().some((c) => c.name.startsWith('sb-') && c.name.includes('auth-token'));
    const supabase = hasSession ? await createClient() : null;

    after(async () => {
        if (supabase) {
            try {
                const { data } = await supabase.auth.getUser();
                row.user_id = data.user?.id ?? null;
            } catch { /* anonymous */ }
        }
        const { error } = await createAdminClient().from('page_views').insert(row);
        if (error && error.code !== '23505') console.error('[track] insert failed:', error.message);
    });

    return noContent();
}

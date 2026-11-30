/**
 * GET /api/go?u=<partner url>&s=<surface>&sig=<hmac>
 *
 * Affiliate click-out. Checks the signature and partner allowlist (so this is not
 * an open redirect), logs an `affiliate_click` event (/admin/analytics), adds the
 * Travelpayouts marker, then redirects to the partner site.
 */
import { NextResponse, after } from 'next/server';
import { brandForUrl } from '@/lib/travel-search/affiliate';
import { isSurface, resolvePartnerUrl, verifyGo } from '@/lib/travel-search/go-link';
import { trackEvent } from '@/lib/analytics/track-event';
import { allowIp } from '@/lib/geo/rate-limit';

const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless/i;

export async function GET(req: Request) {
    const params = new URL(req.url).searchParams;
    const target = params.get('u') || '';
    const surface = params.get('s') || '';
    const sig = params.get('sig') || '';

    const brand = brandForUrl(target);
    if (!brand || !isSurface(surface) || !verifyGo(target, surface, sig)) {
        return NextResponse.json({ error: 'Invalid link' }, { status: 400 });
    }
    if (!allowIp(req.headers, 'affiliate-go', 60)) {
        return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    }

    const { url, affiliate } = await resolvePartnerUrl(target, brand, surface);

    if (!BOT_RE.test(req.headers.get('user-agent') || '')) {
        const headers = req.headers;
        after(() =>
            trackEvent('affiliate_click', { brand, surface, affiliate, host: new URL(target).hostname }, { headers, path: `/go/${surface}` }),
        );
    }

    const res = NextResponse.redirect(url, 302);
    res.headers.set('Cache-Control', 'no-store');
    res.headers.set('X-Robots-Tag', 'noindex, nofollow');
    return res;
}

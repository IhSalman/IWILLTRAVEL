/**
 * POST /api/credits/purchase
 *
 * Body: { packName: string, uiMode?: 'hosted' | 'embedded' }
 *
 * Starts a Stripe Checkout session for a credit pack: { url } for the hosted
 * page (default) or { clientSecret } for the embedded on-page form.
 * Credits are added ONLY by the signed Stripe webhook (/api/webhooks/stripe)
 * after payment succeeds — never by this route.
 */
import { NextResponse, after } from 'next/server';
import { trackEvent } from '@/lib/analytics/track-event';
import { requireAuth } from '@/utils/auth';
import { createCreditCheckout, findCreditPack } from '@/utils/stripe';

export async function POST(req: Request) {
    const authResult = await requireAuth();
    if ('error' in authResult) return authResult.error;
    const { user } = authResult;

    try {
        const body = await req.json().catch(() => ({}));
        const packName = typeof body?.packName === 'string' ? body.packName : '';
        const uiMode = body?.uiMode === 'embedded' ? 'embedded' : 'hosted';

        if (!findCreditPack(packName)) {
            return NextResponse.json({ error: 'Invalid credit pack' }, { status: 400 });
        }

        const checkout = await createCreditCheckout(user, packName, uiMode);
        after(() => trackEvent('checkout_started', { kind: 'credits', pack: packName, uiMode }, { userId: user.id, headers: req.headers }));
        return NextResponse.json(checkout);
    } catch (error) {
        console.error('[Credits Purchase] Error:', error);
        return NextResponse.json({ error: 'Failed to start checkout' }, { status: 500 });
    }
}

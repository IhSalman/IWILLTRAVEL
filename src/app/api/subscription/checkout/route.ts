/**
 * POST /api/subscription/checkout
 * Body: { plan: 'starter' | 'pro', billing: 'monthly' | 'yearly', uiMode?: 'hosted' | 'embedded' }
 *
 * Starts a Stripe Checkout subscription session.
 *  - uiMode 'hosted' (default) → { url } to redirect to Stripe
 *  - uiMode 'embedded'         → { clientSecret } for the on-page payment form
 * The plan is activated by the Stripe webhook, not here.
 */
import { NextResponse, after } from 'next/server';
import { trackEvent } from '@/lib/analytics/track-event';
import { z } from 'zod';
import { requireAuth } from '@/utils/auth';
import { createPlanCheckout } from '@/utils/stripe';

const BodySchema = z.object({
    plan: z.enum(['starter', 'pro']),
    billing: z.enum(['monthly', 'yearly']).default('monthly'),
    uiMode: z.enum(['hosted', 'embedded']).default('hosted'),
});

export async function POST(req: Request) {
    const authResult = await requireAuth();
    if ('error' in authResult) return authResult.error;
    const { user } = authResult;

    const parsed = BodySchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) {
        return NextResponse.json({ error: 'Invalid plan or billing cycle' }, { status: 400 });
    }

    try {
        const { plan, billing, uiMode } = parsed.data;
        const checkout = await createPlanCheckout(user, plan, billing, uiMode);
        after(() => trackEvent('checkout_started', { kind: 'subscription', plan, billing, uiMode }, { userId: user.id, headers: req.headers }));
        return NextResponse.json(checkout);
    } catch (error) {
        console.error('[Subscription Checkout] Error:', error);
        return NextResponse.json({ error: 'Failed to start checkout' }, { status: 500 });
    }
}

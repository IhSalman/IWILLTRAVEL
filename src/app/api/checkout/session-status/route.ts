/**
 * GET /api/checkout/session-status?session_id=cs_...
 *
 * Tells the pricing page how one of the signed-in user's Checkout Sessions
 * ended, after Stripe sends a buyer back from a redirect-based payment
 * method. Read-only: plans and credits are still granted by the webhook.
 */
import { NextResponse } from 'next/server';
import { requireAuth } from '@/utils/auth';
import { getCheckoutSessionStatus } from '@/utils/stripe';

const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]+$/;

export async function GET(req: Request) {
    const authResult = await requireAuth();
    if ('error' in authResult) return authResult.error;
    const { user } = authResult;

    const sessionId = new URL(req.url).searchParams.get('session_id') ?? '';
    if (!SESSION_ID.test(sessionId)) {
        return NextResponse.json({ error: 'Invalid session id' }, { status: 400 });
    }

    try {
        const status = await getCheckoutSessionStatus(user, sessionId);
        if (!status) return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        return NextResponse.json(status);
    } catch (error) {
        console.error('[Checkout Status] Error:', error);
        return NextResponse.json({ error: 'Could not check payment status' }, { status: 500 });
    }
}

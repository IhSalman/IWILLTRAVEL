/**
 * Browser-side helpers for starting Stripe Checkout and resuming it after signup/login.
 *
 * Flow: Pricing button → POST /api/subscription/checkout
 *   - signed in  → Stripe's payment form opens in a modal on the pricing page (embedded),
 *                  or, without NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY, a redirect to Stripe (hosted)
 *   - signed out → /signup?plan=pro&billing=monthly → after auth → /pricing?checkout=pro&billing=monthly
 *     → Pricing page auto-starts checkout.
 */

/** The on-page form needs the publishable key; without it checkout falls back to Stripe's hosted page. */
export const EMBEDDED_CHECKOUT_ENABLED = Boolean(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY);

export type CheckoutPlan = 'starter' | 'pro';
export type CheckoutBilling = 'monthly' | 'yearly';

export interface CheckoutIntent {
    plan: CheckoutPlan;
    billing: CheckoutBilling;
}

/** Reads and validates a plan/billing pair from a query string. */
export function readCheckoutIntent(search: string, planKey = 'plan'): CheckoutIntent | null {
    const params = new URLSearchParams(search);
    const plan = params.get(planKey);
    const billingRaw = params.get('billing');
    if (plan !== 'starter' && plan !== 'pro') return null;
    const billing: CheckoutBilling = billingRaw === 'yearly' || billingRaw === 'annual' ? 'yearly' : 'monthly';
    return { plan, billing };
}

/** Locale-less path that resumes checkout on the pricing page. */
export function checkoutResumePath({ plan, billing }: CheckoutIntent): string {
    return `/pricing?checkout=${plan}&billing=${billing}`;
}

/** Query string used to carry the intent through signup/login. */
export function checkoutIntentQuery({ plan, billing }: CheckoutIntent): string {
    return `?plan=${plan}&billing=${billing}`;
}

export type StartCheckoutResult =
    | { status: 'embedded'; clientSecret: string }
    | { status: 'redirecting' }
    | { status: 'unauthenticated' }
    | { status: 'error'; message: string };

export async function startPlanCheckout(intent: CheckoutIntent): Promise<StartCheckoutResult> {
    try {
        const res = await fetch('/api/subscription/checkout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...intent, uiMode: EMBEDDED_CHECKOUT_ENABLED ? 'embedded' : 'hosted' }),
        });

        if (res.status === 401) return { status: 'unauthenticated' };

        const data = await res.json().catch(() => ({}));
        if (res.ok && typeof data?.clientSecret === 'string') {
            return { status: 'embedded', clientSecret: data.clientSecret };
        }
        if (res.ok && typeof data?.url === 'string') {
            window.location.href = data.url;
            return { status: 'redirecting' };
        }
        return { status: 'error', message: data?.error || 'Could not start checkout. Please try again.' };
    } catch {
        return { status: 'error', message: 'Network error. Please check your connection and try again.' };
    }
}

export type ReturnedCheckout =
    | { status: 'paid' }
    | { status: 'processing' }
    | { status: 'unfinished' }
    | { status: 'unknown' };

/**
 * After Stripe sends a buyer back (/pricing?session_id=cs_...), ask how the session ended.
 * 'paid' only means Stripe took the payment; the webhook activates the plan moments later.
 * 'processing' is a completed checkout whose bank payment has not cleared yet.
 */
export async function checkReturnedCheckout(sessionId: string): Promise<ReturnedCheckout> {
    try {
        const res = await fetch(`/api/checkout/session-status?session_id=${encodeURIComponent(sessionId)}`);
        if (!res.ok) return { status: 'unknown' };
        const data = await res.json();
        if (data?.status === 'complete') {
            return { status: data.paymentStatus === 'unpaid' ? 'processing' : 'paid' };
        }
        if (data?.status === 'open' || data?.status === 'expired') return { status: 'unfinished' };
        return { status: 'unknown' };
    } catch {
        return { status: 'unknown' };
    }
}

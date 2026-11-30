/**
 * Stripe helpers — Checkout sessions for credit packs and subscriptions.
 *
 * Two ways to show the same Checkout Session:
 *  - 'hosted'   → redirect to checkout.stripe.com (default; the mobile app relies on this)
 *  - 'embedded' → Stripe's payment form rendered inside our own pricing page
 *
 * Money is NEVER granted here. Credits / plans are only applied by the
 * signed webhook at /api/webhooks/stripe after Stripe confirms payment.
 */
import Stripe from 'stripe';
import type { User } from '@supabase/supabase-js';
import { createAdminClient } from '@/utils/supabase/admin';
import { CREDIT_PACKS, PLAN_PRICING, type PlanType } from '@/utils/plan-limits';
import { getSiteUrl } from '@/utils/site-url';

export { getSiteUrl };

let stripeClient: Stripe | null = null;

export function getStripe(): Stripe {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error('STRIPE_SECRET_KEY is not configured');
    if (!stripeClient) stripeClient = new Stripe(key);
    return stripeClient;
}



export type PaidPlan = Exclude<PlanType, 'free' | 'enterprise'>;
export type BillingCycle = 'monthly' | 'yearly';
export type CheckoutUiMode = 'hosted' | 'embedded';

/** Hosted sessions return a URL to redirect to; embedded ones return the secret Stripe.js mounts. */
export type CheckoutStart = { url: string } | { clientSecret: string };

export function findCreditPack(packName: string) {
    return CREDIT_PACKS.find(p => p.name.toLowerCase() === packName.toLowerCase()) ?? null;
}

/** Reuse the user's Stripe customer so subscriptions and purchases stay linked. */
async function getOrCreateCustomer(user: User): Promise<string> {
    const supabase = createAdminClient();
    const { data } = await supabase
        .from('user_subscriptions')
        .select('stripe_customer_id')
        .eq('user_id', user.id)
        .maybeSingle();

    if (data?.stripe_customer_id) return data.stripe_customer_id as string;

    const customer = await getStripe().customers.create({
        email: user.email ?? undefined,
        metadata: { userId: user.id },
    });

    await supabase
        .from('user_subscriptions')
        .upsert(
            { user_id: user.id, stripe_customer_id: customer.id, updated_at: new Date().toISOString() },
            { onConflict: 'user_id' }
        );

    return customer.id;
}

/** Where Stripe sends the buyer when payment ends, per UI mode. */
function completionParams(uiMode: CheckoutUiMode): Stripe.Checkout.SessionCreateParams {
    const site = getSiteUrl();
    if (uiMode === 'embedded') {
        return {
            ui_mode: 'embedded',
            // Card payments finish inside the form (the page's onComplete fires).
            // Only redirect-based methods (bank / wallet apps) leave and come back here.
            redirect_on_completion: 'if_required',
            return_url: `${site}/pricing?session_id={CHECKOUT_SESSION_ID}`,
        };
    }
    return {
        success_url: `${site}/dashboard?checkout=success`,
        cancel_url: `${site}/pricing?checkout=cancelled`,
    };
}

function toCheckoutStart(session: Stripe.Checkout.Session): CheckoutStart {
    if (session.ui_mode === 'embedded') {
        if (!session.client_secret) throw new Error('Stripe did not return a client secret');
        return { clientSecret: session.client_secret };
    }
    if (!session.url) throw new Error('Stripe did not return a checkout URL');
    return { url: session.url };
}

export async function createCreditCheckout(
    user: User,
    packName: string,
    uiMode: CheckoutUiMode = 'hosted',
): Promise<CheckoutStart> {
    const pack = findCreditPack(packName);
    if (!pack) throw new Error('Invalid credit pack');

    const session = await getStripe().checkout.sessions.create({
        mode: 'payment',
        customer: await getOrCreateCustomer(user),
        client_reference_id: user.id,
        line_items: [{
            quantity: 1,
            price_data: {
                currency: 'eur',
                unit_amount: pack.priceEur * 100,
                product_data: { name: `${pack.name} credit pack (${pack.credits} credits)` },
            },
        }],
        metadata: { userId: user.id, kind: 'credits', pack: pack.name },
        ...completionParams(uiMode),
    });

    return toCheckoutStart(session);
}

export async function createPlanCheckout(
    user: User,
    plan: PaidPlan,
    billing: BillingCycle,
    uiMode: CheckoutUiMode = 'hosted',
): Promise<CheckoutStart> {
    const price = PLAN_PRICING[plan];
    const amount = billing === 'yearly' ? price.yearly : price.monthly;
    const metadata = { userId: user.id, kind: 'subscription', plan, billing };

    const session = await getStripe().checkout.sessions.create({
        mode: 'subscription',
        customer: await getOrCreateCustomer(user),
        client_reference_id: user.id,
        line_items: [{
            quantity: 1,
            price_data: {
                currency: 'eur',
                unit_amount: Math.round(amount * 100),
                recurring: { interval: billing === 'yearly' ? 'year' : 'month' },
                product_data: { name: `IWILLTRAVEL ${plan[0].toUpperCase()}${plan.slice(1)} (${billing})` },
            },
        }],
        metadata,
        subscription_data: { metadata },
        allow_promotion_codes: true,
        ...completionParams(uiMode),
    });

    return toCheckoutStart(session);
}

export interface CheckoutSessionStatus {
    status: Stripe.Checkout.Session.Status | null;
    paymentStatus: Stripe.Checkout.Session.PaymentStatus;
    kind: string | null;
    plan: string | null;
}

/**
 * Status of one of the user's own Checkout Sessions, for the page buyers return to.
 * Read-only: it tells the UI what happened; the webhook still does the granting.
 * Returns null when the session does not exist or belongs to someone else.
 */
export async function getCheckoutSessionStatus(user: User, sessionId: string): Promise<CheckoutSessionStatus | null> {
    let session: Stripe.Checkout.Session;
    try {
        session = await getStripe().checkout.sessions.retrieve(sessionId);
    } catch (err) {
        if (err instanceof Stripe.errors.StripeInvalidRequestError) return null;
        throw err;
    }

    const owner = session.metadata?.userId || session.client_reference_id;
    if (owner !== user.id) return null;

    return {
        status: session.status,
        paymentStatus: session.payment_status,
        kind: session.metadata?.kind ?? null,
        plan: session.metadata?.plan ?? null,
    };
}

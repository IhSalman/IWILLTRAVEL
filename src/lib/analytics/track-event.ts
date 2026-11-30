/**
 * Server-side conversion events (signup, itinerary_generated, checkout_started,
 * payment_completed, ...). Stored in `analytics_events` and shown on /admin/analytics.
 * Never throws; never blocks the caller.
 */
import { createAdminClient } from '@/utils/supabase/admin';
import { dailyVisitorHash } from '@/lib/analytics/hash';

type HeaderSource = { get(name: string): string | null };

export interface TrackEventContext {
    userId?: string | null;
    /** Request headers, so the event links to the visitor's daily hash. */
    headers?: HeaderSource;
    path?: string;
}

export function trackEvent(name: string, props: Record<string, unknown> = {}, ctx: TrackEventContext = {}): Promise<void> {
    return (async () => {
        try {
            const userId = ctx.userId && ctx.userId !== 'guest' ? ctx.userId : null;
            const { error } = await createAdminClient().from('analytics_events').insert({
                name,
                props,
                user_id: userId,
                path: ctx.path ?? null,
                visitor_hash: ctx.headers ? dailyVisitorHash(ctx.headers) : null,
            });
            if (error) console.error(`[analytics] event "${name}" failed:`, error.message);
        } catch (err) {
            console.error(`[analytics] event "${name}" failed:`, err);
        }
    })();
}

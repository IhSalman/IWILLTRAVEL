/**
 * GET /api/cron/analytics-retention — daily (vercel.json).
 *
 * Deletes raw analytics older than the retention window:
 *   page_views, analytics_events  → 13 months
 *   api_usage_logs                → 6 months
 * ai_usage_logs is kept (billing-relevant).
 * Protected by CRON_SECRET (Vercel sends it as a Bearer token).
 */
import { NextResponse } from 'next/server';
import { createAdminClient } from '@/utils/supabase/admin';

const RETENTION: { table: string; months: number }[] = [
    { table: 'page_views', months: 13 },
    { table: 'analytics_events', months: 13 },
    { table: 'api_usage_logs', months: 6 },
];

export async function GET(req: Request) {
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret || req.headers.get('authorization') !== `Bearer ${cronSecret}`) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const supabase = createAdminClient();
    const results: Record<string, number | string> = {};

    for (const { table, months } of RETENTION) {
        const cutoff = new Date();
        cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
        const { error, count } = await supabase
            .from(table)
            .delete({ count: 'exact' })
            .lt('created_at', cutoff.toISOString());
        results[table] = error ? `error: ${error.message}` : count ?? 0;
    }

    console.log('[cron/analytics-retention]', results);
    return NextResponse.json({ ok: true, deleted: results });
}

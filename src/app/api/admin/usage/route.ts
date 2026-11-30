import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/utils/supabase/admin';
import { requireAdmin } from '@/utils/require-admin';
import { parsePeriod } from '@/lib/analytics/period';

/**
 * GET /api/admin/usage?period=today|7d|30d|90d|all  or  ?from=&to=
 * AI token usage + paid external API usage, aggregated in Postgres.
 */
export async function GET(req: NextRequest) {
    const guard = await requireAdmin();
    if ('error' in guard) return guard.error;

    const { from, to, period } = parsePeriod(new URL(req.url).searchParams);
    const admin = createAdminClient();
    const range = { p_from: from.toISOString(), p_to: to.toISOString() };

    const [ai, api] = await Promise.all([
        admin.rpc('ai_usage_report', range),
        admin.rpc('api_usage_report', range),
    ]);
    if (ai.error) return NextResponse.json({ error: ai.error.message }, { status: 500 });
    if (api.error) return NextResponse.json({ error: api.error.message }, { status: 500 });

    // Attach emails to the top spenders (auth.users is not exposed to SQL here).
    const aiData = ai.data as { topUsers?: { user_id: string; email?: string | null }[] } & Record<string, unknown>;
    const topUsers = aiData.topUsers ?? [];
    await Promise.all(
        topUsers.map(async (u) => {
            const { data } = await admin.auth.admin.getUserById(u.user_id).catch(() => ({ data: null }));
            u.email = data?.user?.email ?? null;
        }),
    );

    return NextResponse.json({ period, from: from.toISOString(), to: to.toISOString(), ai: aiData, api: api.data });
}

import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/utils/supabase/admin';
import { requireAdmin } from '@/utils/require-admin';
import { parsePeriod } from '@/lib/analytics/period';

/** GET /api/admin/analytics?period=today|7d|30d|90d|all  or  ?from=&to= — visitor report. */
export async function GET(req: NextRequest) {
    const guard = await requireAdmin();
    if ('error' in guard) return guard.error;

    const { from, to, period } = parsePeriod(new URL(req.url).searchParams);
    const { data, error } = await createAdminClient().rpc('analytics_report', {
        p_from: from.toISOString(),
        p_to: to.toISOString(),
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ period, from: from.toISOString(), to: to.toISOString(), ...(data as object) });
}

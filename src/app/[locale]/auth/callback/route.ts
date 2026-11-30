import { createClient } from '@/utils/supabase/server';
import { NextResponse, after } from 'next/server';
import { trackEvent } from '@/lib/analytics/track-event';

export async function GET(request: Request) {
    const { searchParams, origin } = new URL(request.url);
    const code = searchParams.get('code');
    const next = searchParams.get('next') ?? '/dashboard';

    if (code) {
        const supabase = await createClient();
        const { data, error } = await supabase.auth.exchangeCodeForSession(code);
        if (!error) {
            const user = data.user;
            const createdAt = user?.created_at ? Date.parse(user.created_at) : 0;
            const event = Date.now() - createdAt < 10 * 60 * 1000 ? 'signup' : 'login';
            const provider = user?.app_metadata?.provider ?? 'email';
            after(() => trackEvent(event, { provider }, { userId: user?.id, headers: request.headers }));
            return NextResponse.redirect(`${origin}${next}`);
        }
    }

    // Return the user to login page on error
    return NextResponse.redirect(`${origin}/login?error=auth_callback_failed`);
}

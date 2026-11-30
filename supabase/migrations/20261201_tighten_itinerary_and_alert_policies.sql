-- Tighten two over-broad RLS policies.
--
-- 1. itineraries: "Users can view all itineraries" let anyone with the anon key read every
--    trip, private ones included. Owners now see their own; others see only is_public trips.
--    Server code that needs every row (cron jobs, admin stats) uses the service role.
-- 2. disruption_alerts: "Service role can insert" had WITH CHECK (true), so any signed-in
--    user could insert alerts into anyone's account. The service role bypasses RLS, so the
--    policy is unnecessary and is dropped.

DROP POLICY IF EXISTS "Users can view all itineraries." ON public.itineraries;
DROP POLICY IF EXISTS "Users can view own or public itineraries" ON public.itineraries;
CREATE POLICY "Users can view own or public itineraries" ON public.itineraries
    FOR SELECT USING (auth.uid() = user_id OR is_public = true);

DROP POLICY IF EXISTS "Service role can insert" ON public.disruption_alerts;

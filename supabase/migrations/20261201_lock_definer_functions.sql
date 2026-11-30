-- Lock down SECURITY DEFINER functions flagged by the Supabase security advisor.
--
-- increment_usage took any user id and any amount and was callable by anon via
-- /rest/v1/rpc/increment_usage: a negative amount reset a user's quota. The app only
-- calls it with the service role (src/utils/usage.ts), so public access is removed.
-- The other three are trigger functions; triggers keep working without EXECUTE grants.

ALTER FUNCTION public.increment_usage(uuid, text, text, numeric) SET search_path = public;
ALTER FUNCTION public.handle_new_user_subscription() SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.increment_usage(uuid, text, text, numeric) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_new_user()                         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_new_user_subscription()            FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable()                         FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.increment_usage(uuid, text, text, numeric) TO service_role;

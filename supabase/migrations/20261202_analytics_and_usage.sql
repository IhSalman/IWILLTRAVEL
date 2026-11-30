-- First-party visitor analytics, AI token usage columns, and paid-API usage log.
-- All tables are service-role only (RLS on, no policies). Report functions are
-- not callable by anon/authenticated; the admin API calls them with the service role.

-- ── Page views (src/app/api/track/route.ts) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS public.page_views (
    id             UUID PRIMARY KEY,                 -- generated in the browser, used for the duration update
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    visitor_hash   TEXT NOT NULL,                    -- sha256(salt + UTC day + ip + ua); raw IP never stored
    path           TEXT NOT NULL,
    locale         TEXT,
    referrer_host  TEXT,
    referrer_path  TEXT,
    utm_source     TEXT,
    utm_medium     TEXT,
    utm_campaign   TEXT,
    utm_term       TEXT,
    utm_content    TEXT,
    country        TEXT,
    region         TEXT,
    city           TEXT,
    device_type    TEXT,                             -- desktop | mobile | tablet
    browser        TEXT,
    os             TEXT,
    screen_w       INT,
    user_id        UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    duration_ms    INT
);

CREATE INDEX IF NOT EXISTS page_views_created_idx ON public.page_views (created_at DESC);
CREATE INDEX IF NOT EXISTS page_views_visitor_idx ON public.page_views (visitor_hash, created_at);
CREATE INDEX IF NOT EXISTS page_views_path_idx    ON public.page_views (path, created_at DESC);
CREATE INDEX IF NOT EXISTS page_views_country_idx ON public.page_views (country, created_at DESC);

ALTER TABLE public.page_views ENABLE ROW LEVEL SECURITY;

-- ── Conversion / custom events (src/lib/analytics/track-event.ts) ───────────
CREATE TABLE IF NOT EXISTS public.analytics_events (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    visitor_hash  TEXT,
    user_id       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    name          TEXT NOT NULL,
    path          TEXT,
    props         JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS analytics_events_created_idx ON public.analytics_events (created_at DESC);
CREATE INDEX IF NOT EXISTS analytics_events_name_idx    ON public.analytics_events (name, created_at DESC);

ALTER TABLE public.analytics_events ENABLE ROW LEVEL SECURITY;

-- ── AI usage log: columns logAiUsage already writes, plus new detail ───────
ALTER TABLE public.ai_usage_logs
    ADD COLUMN IF NOT EXISTS input_tokens  INT,
    ADD COLUMN IF NOT EXISTS output_tokens INT,
    ADD COLUMN IF NOT EXISTS model_used    TEXT,
    ADD COLUMN IF NOT EXISTS provider      TEXT,
    ADD COLUMN IF NOT EXISTS latency_ms    INT,
    ADD COLUMN IF NOT EXISTS success       BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS fell_back     BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS request_id    TEXT;

CREATE INDEX IF NOT EXISTS ai_usage_logs_created_idx ON public.ai_usage_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_logs_feature_idx ON public.ai_usage_logs (feature_type, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_usage_logs_user_idx    ON public.ai_usage_logs (user_id, created_at DESC);

-- ── Paid external API calls (src/lib/usage/api-usage.ts) ────────────────────
CREATE TABLE IF NOT EXISTS public.api_usage_logs (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    provider       TEXT NOT NULL,                    -- google | aerodatabox | elevenlabs | amadeus | ...
    endpoint       TEXT NOT NULL,                    -- places.searchText | routes | flight-status | ...
    cache_hit      BOOLEAN NOT NULL DEFAULT false,
    unit_cost      NUMERIC NOT NULL DEFAULT 0,       -- list price of one call (or of `units`)
    cost_estimate  NUMERIC NOT NULL DEFAULT 0,       -- what was actually spent (0 on a cache hit)
    units          NUMERIC NOT NULL DEFAULT 1,       -- e.g. characters for TTS
    user_id        UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    feature        TEXT,
    status         TEXT                              -- ok | error | <http status>
);

CREATE INDEX IF NOT EXISTS api_usage_logs_created_idx  ON public.api_usage_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS api_usage_logs_provider_idx ON public.api_usage_logs (provider, endpoint, created_at DESC);

ALTER TABLE public.api_usage_logs ENABLE ROW LEVEL SECURITY;

-- ── Report: visitors ────────────────────────────────────────────────────────
-- Sessions: same visitor_hash, a gap of more than 30 minutes starts a new one.
-- "visitors" counts distinct daily hashes, so one person on two days counts twice.
CREATE OR REPLACE FUNCTION public.analytics_report(p_from TIMESTAMPTZ, p_to TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = public
AS $$
WITH pv AS (
    SELECT * FROM public.page_views WHERE created_at >= p_from AND created_at < p_to
),
ordered AS (
    SELECT visitor_hash, path, created_at,
           lag(created_at) OVER (PARTITION BY visitor_hash ORDER BY created_at) AS prev_at
    FROM pv
),
marked AS (
    SELECT *, CASE WHEN prev_at IS NULL OR created_at - prev_at > interval '30 minutes' THEN 1 ELSE 0 END AS is_new
    FROM ordered
),
numbered AS (
    SELECT *, sum(is_new) OVER (PARTITION BY visitor_hash ORDER BY created_at ROWS UNBOUNDED PRECEDING) AS sess_no
    FROM marked
),
sessions AS (
    SELECT visitor_hash, sess_no, count(*) AS views,
           (array_agg(path ORDER BY created_at))[1] AS entry_path
    FROM numbered GROUP BY visitor_hash, sess_no
),
ev AS (
    SELECT * FROM public.analytics_events WHERE created_at >= p_from AND created_at < p_to
)
SELECT jsonb_build_object(
    'summary', jsonb_build_object(
        'pageviews',      (SELECT count(*) FROM pv),
        'visitors',       (SELECT count(DISTINCT visitor_hash) FROM pv),
        'sessions',       (SELECT count(*) FROM sessions),
        'bounceRate',     (SELECT CASE WHEN count(*) = 0 THEN 0 ELSE round(100.0 * count(*) FILTER (WHERE views = 1) / count(*), 1) END FROM sessions),
        'avgDurationMs',  (SELECT coalesce(round(avg(duration_ms)), 0) FROM pv WHERE duration_ms BETWEEN 500 AND 1800000),
        'signedInViews',  (SELECT count(*) FROM pv WHERE user_id IS NOT NULL),
        'liveVisitors',   (SELECT count(DISTINCT visitor_hash) FROM public.page_views WHERE created_at > now() - interval '5 minutes')
    ),
    'daily', (SELECT coalesce(jsonb_agg(d ORDER BY d.date), '[]'::jsonb) FROM (
        SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS date,
               count(*) AS pageviews, count(DISTINCT visitor_hash) AS visitors
        FROM pv GROUP BY 1) d),
    'pages', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT path AS key, count(*) AS views, count(DISTINCT visitor_hash) AS visitors,
               coalesce(round(avg(duration_ms) FILTER (WHERE duration_ms BETWEEN 500 AND 1800000)), 0) AS avg_ms
        FROM pv GROUP BY path ORDER BY views DESC LIMIT 50) t),
    'entryPages', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT entry_path AS key, count(*) AS sessions,
               round(100.0 * count(*) FILTER (WHERE views = 1) / count(*), 1) AS bounce_rate
        FROM sessions GROUP BY entry_path ORDER BY sessions DESC LIMIT 25) t),
    'referrers', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT coalesce(referrer_host, '(direct)') AS key, count(*) AS views, count(DISTINCT visitor_hash) AS visitors
        FROM pv GROUP BY 1 ORDER BY views DESC LIMIT 25) t),
    'campaigns', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT utm_source AS source, utm_medium AS medium, utm_campaign AS campaign,
               count(*) AS views, count(DISTINCT visitor_hash) AS visitors
        FROM pv WHERE utm_source IS NOT NULL OR utm_campaign IS NOT NULL
        GROUP BY 1, 2, 3 ORDER BY views DESC LIMIT 25) t),
    'countries', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT coalesce(country, '??') AS key, count(*) AS views, count(DISTINCT visitor_hash) AS visitors
        FROM pv GROUP BY 1 ORDER BY visitors DESC LIMIT 50) t),
    'cities', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT coalesce(country, '??') AS country, city AS key, count(*) AS views, count(DISTINCT visitor_hash) AS visitors
        FROM pv WHERE city IS NOT NULL GROUP BY 1, 2 ORDER BY visitors DESC LIMIT 100) t),
    'devices', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT coalesce(device_type, 'unknown') AS key, count(DISTINCT visitor_hash) AS visitors, count(*) AS views
        FROM pv GROUP BY 1 ORDER BY visitors DESC) t),
    'browsers', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT coalesce(browser, 'unknown') AS key, count(DISTINCT visitor_hash) AS visitors, count(*) AS views
        FROM pv GROUP BY 1 ORDER BY visitors DESC LIMIT 15) t),
    'os', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT coalesce(os, 'unknown') AS key, count(DISTINCT visitor_hash) AS visitors, count(*) AS views
        FROM pv GROUP BY 1 ORDER BY visitors DESC LIMIT 15) t),
    'locales', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT coalesce(locale, 'unknown') AS key, count(DISTINCT visitor_hash) AS visitors, count(*) AS views
        FROM pv GROUP BY 1 ORDER BY visitors DESC) t),
    'events', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT name AS key, count(*) AS count,
               count(DISTINCT coalesce(visitor_hash, user_id::text)) AS uniques
        FROM ev GROUP BY name ORDER BY count DESC) t)
);
$$;

-- ── Report: AI token usage ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ai_usage_report(p_from TIMESTAMPTZ, p_to TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = public
AS $$
WITH l AS (
    SELECT *, coalesce(model_used, 'unknown') AS model,
           coalesce(cost_estimate, 0) AS cost,
           coalesce(input_tokens, 0) AS tin, coalesce(output_tokens, 0) AS tout,
           coalesce(tokens_used, coalesce(input_tokens, 0) + coalesce(output_tokens, 0)) AS ttotal
    FROM public.ai_usage_logs
    WHERE created_at >= p_from AND created_at < p_to
      AND feature_type <> 'credit_purchase'          -- revenue rows written by the Stripe webhook
),
runs AS (
    SELECT request_id, sum(cost) AS cost, sum(ttotal) AS tokens
    FROM l WHERE request_id IS NOT NULL AND feature_type IN ('itinerary-plan', 'itinerary-compose')
    GROUP BY request_id
)
SELECT jsonb_build_object(
    'summary', jsonb_build_object(
        'requests',      (SELECT count(*) FROM l),
        'inputTokens',   (SELECT coalesce(sum(tin), 0) FROM l),
        'outputTokens',  (SELECT coalesce(sum(tout), 0) FROM l),
        'totalTokens',   (SELECT coalesce(sum(ttotal), 0) FROM l),
        'cost',          (SELECT coalesce(sum(cost), 0) FROM l),
        'failures',      (SELECT count(*) FROM l WHERE NOT success),
        'fallbacks',     (SELECT count(*) FROM l WHERE fell_back),
        'avgLatencyMs',  (SELECT coalesce(round(avg(latency_ms)), 0) FROM l WHERE latency_ms IS NOT NULL),
        'itineraryRuns', (SELECT count(*) FROM runs),
        'avgCostPerItinerary', (SELECT coalesce(avg(cost), 0) FROM runs),
        'avgTokensPerItinerary', (SELECT coalesce(round(avg(tokens)), 0) FROM runs)
    ),
    'dailyByModel', (SELECT coalesce(jsonb_agg(d ORDER BY d.date), '[]'::jsonb) FROM (
        SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS date, model,
               sum(cost) AS cost, sum(ttotal) AS tokens, count(*) AS requests
        FROM l GROUP BY 1, 2) d),
    'byFeature', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT coalesce(feature_type, 'unknown') AS key, count(*) AS requests,
               sum(tin) AS input_tokens, sum(tout) AS output_tokens, sum(ttotal) AS tokens,
               sum(cost) AS cost, count(*) FILTER (WHERE NOT success) AS failures
        FROM l GROUP BY 1 ORDER BY cost DESC) t),
    'byModel', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT model AS key, coalesce(provider, 'unknown') AS provider, count(*) AS requests,
               sum(tin) AS input_tokens, sum(tout) AS output_tokens, sum(cost) AS cost,
               coalesce(round(avg(latency_ms)), 0) AS avg_latency_ms
        FROM l GROUP BY 1, 2 ORDER BY cost DESC) t),
    'topUsers', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT user_id, count(*) AS requests, sum(ttotal) AS tokens, sum(cost) AS cost
        FROM l WHERE user_id IS NOT NULL GROUP BY user_id ORDER BY cost DESC LIMIT 20) t),
    'guest', (SELECT jsonb_build_object('requests', count(*), 'tokens', coalesce(sum(ttotal), 0), 'cost', coalesce(sum(cost), 0))
              FROM l WHERE user_id IS NULL),
    'recent', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT id, created_at, feature_type AS feature, model, provider, tin AS input_tokens, tout AS output_tokens,
               ttotal AS tokens, cost, latency_ms, success, fell_back, left(user_id::text, 8) AS user_id
        FROM l ORDER BY created_at DESC LIMIT 50) t)
);
$$;

-- ── Report: paid external APIs ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.api_usage_report(p_from TIMESTAMPTZ, p_to TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql STABLE
SET search_path = public
AS $$
WITH a AS (
    SELECT * FROM public.api_usage_logs WHERE created_at >= p_from AND created_at < p_to
)
SELECT jsonb_build_object(
    'summary', jsonb_build_object(
        'calls',   (SELECT count(*) FROM a),
        'billable',(SELECT count(*) FROM a WHERE NOT cache_hit),
        'cacheHits', (SELECT count(*) FROM a WHERE cache_hit),
        'cost',    (SELECT coalesce(sum(cost_estimate), 0) FROM a),
        'saved',   (SELECT coalesce(sum(unit_cost * units), 0) FROM a WHERE cache_hit),
        'errors',  (SELECT count(*) FROM a WHERE status IS NOT NULL AND status <> 'ok')
    ),
    'daily', (SELECT coalesce(jsonb_agg(d ORDER BY d.date), '[]'::jsonb) FROM (
        SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS date, provider,
               count(*) FILTER (WHERE NOT cache_hit) AS billable, sum(cost_estimate) AS cost
        FROM a GROUP BY 1, 2) d),
    'byEndpoint', (SELECT coalesce(jsonb_agg(t), '[]'::jsonb) FROM (
        SELECT provider, endpoint, count(*) AS calls,
               count(*) FILTER (WHERE cache_hit) AS hits,
               count(*) FILTER (WHERE NOT cache_hit) AS billable,
               round(100.0 * count(*) FILTER (WHERE cache_hit) / count(*), 1) AS hit_rate,
               sum(cost_estimate) AS cost,
               coalesce(sum(unit_cost * units) FILTER (WHERE cache_hit), 0) AS saved,
               count(*) FILTER (WHERE status IS NOT NULL AND status <> 'ok') AS errors
        FROM a GROUP BY 1, 2 ORDER BY cost DESC, calls DESC) t)
);
$$;

REVOKE EXECUTE ON FUNCTION public.analytics_report(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ai_usage_report(TIMESTAMPTZ, TIMESTAMPTZ)  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.api_usage_report(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.analytics_report(TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;
GRANT  EXECUTE ON FUNCTION public.ai_usage_report(TIMESTAMPTZ, TIMESTAMPTZ)  TO service_role;
GRANT  EXECUTE ON FUNCTION public.api_usage_report(TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;

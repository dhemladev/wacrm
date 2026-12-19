-- ============================================================
-- 923: Telesure business dashboard (fork-only).
--
-- platform_settings.low_wallet_paise   low-wallet alert threshold
-- platform_settings.last_stats_day / last_alert_day / last_alert_keys
--                                       once-a-day claims for the cron
-- platform_admins.daily_alert           each staff member can stop the push
-- platform_daily_stats                  one snapshot per day (trend chart)
-- account_subscriptions.trial_started_at / converted_at
--                                       trial → paid conversion
-- platform_usage_since(ts)              messages and charges per client
-- ============================================================

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS low_wallet_paise BIGINT NOT NULL DEFAULT 50000 CHECK (low_wallet_paise >= 0),
  ADD COLUMN IF NOT EXISTS last_stats_day   DATE,
  ADD COLUMN IF NOT EXISTS last_alert_day   DATE,
  ADD COLUMN IF NOT EXISTS last_alert_keys  TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.platform_admins
  ADD COLUMN IF NOT EXISTS daily_alert BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS public.platform_daily_stats (
  day            DATE PRIMARY KEY,
  mrr_paise      BIGINT NOT NULL DEFAULT 0,
  clients        INTEGER NOT NULL DEFAULT 0,
  active         INTEGER NOT NULL DEFAULT 0,
  trialing       INTEGER NOT NULL DEFAULT 0,
  past_due       INTEGER NOT NULL DEFAULT 0,
  expired        INTEGER NOT NULL DEFAULT 0,
  wallet_paise   BIGINT NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE public.platform_daily_stats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_daily_stats FROM anon, authenticated;
GRANT ALL ON TABLE public.platform_daily_stats TO service_role;

ALTER TABLE public.account_subscriptions
  ADD COLUMN IF NOT EXISTS trial_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS converted_at     TIMESTAMPTZ;

-- Stamp trial start and trial → paid conversion.
CREATE OR REPLACE FUNCTION public.track_trial_conversion()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'trialing' AND NEW.trial_started_at IS NULL THEN
    NEW.trial_started_at := NOW();
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.status = 'active' AND NEW.trial_started_at IS NOT NULL
     AND NEW.converted_at IS NULL AND OLD.status IS DISTINCT FROM 'active' THEN
    NEW.converted_at := NOW();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS account_subscriptions_trial_conversion ON public.account_subscriptions;
CREATE TRIGGER account_subscriptions_trial_conversion
  BEFORE INSERT OR UPDATE OF status ON public.account_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.track_trial_conversion();

CREATE INDEX IF NOT EXISTS messages_created_at ON public.messages(created_at);

-- Messages sent and charges per client since a time (service role only).
CREATE OR REPLACE FUNCTION public.platform_usage_since(p_since TIMESTAMPTZ)
RETURNS TABLE (account_id UUID, sent BIGINT, received BIGINT, billable BIGINT, charges_paise NUMERIC)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH m AS (
    SELECT c.account_id,
           COUNT(*) FILTER (WHERE m.sender_type <> 'customer') AS sent,
           COUNT(*) FILTER (WHERE m.sender_type = 'customer') AS received
    FROM public.messages m
    JOIN public.conversations c ON c.id = m.conversation_id
    WHERE m.created_at >= p_since
    GROUP BY c.account_id
  ), ch AS (
    SELECT mc.account_id, COUNT(*) FILTER (WHERE mc.billable) AS billable, COALESCE(SUM(mc.amount_paise), 0) AS charges_paise
    FROM public.message_charges mc
    WHERE mc.created_at >= p_since
    GROUP BY mc.account_id
  )
  SELECT COALESCE(m.account_id, ch.account_id),
         COALESCE(m.sent, 0), COALESCE(m.received, 0),
         COALESCE(ch.billable, 0), COALESCE(ch.charges_paise, 0)
  FROM m FULL OUTER JOIN ch ON ch.account_id = m.account_id;
$$;

ALTER FUNCTION public.platform_usage_since(TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.platform_usage_since(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_usage_since(TIMESTAMPTZ) TO service_role;

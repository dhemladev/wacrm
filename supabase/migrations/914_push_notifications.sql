-- ============================================================
-- 914: Installable app push notifications (fork-only)
--
--   push_subscriptions        one row per browser / installed app that
--                             allowed notifications. Users see and
--                             remove their own; the app's server adds
--                             them (it checks the push service host).
--   notification_preferences  per-user switches (new customer message,
--                             assigned to me, SLA alerts).
--   notifications trigger     every new in-app notification (e.g. "a
--                             conversation was assigned to you") is
--                             pushed at once: pg_net calls the app's
--                             /api/push/notify with the cron secret.
--                             The app address and secret come from
--                             Vault (app_base_url, automation_cron_secret);
--                             without them nothing is sent.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id   UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  endpoint     TEXT NOT NULL UNIQUE CHECK (endpoint ~ '^https://' AND length(endpoint) <= 1000),
  p256dh       TEXT NOT NULL CHECK (length(p256dh) <= 200),
  auth         TEXT NOT NULL CHECK (length(auth) <= 100),
  user_agent   TEXT CHECK (length(user_agent) <= 300),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user ON public.push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id      UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  new_message  BOOLEAN NOT NULL DEFAULT TRUE,
  assigned     BOOLEAN NOT NULL DEFAULT TRUE,
  sla          BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.push_subscriptions, public.notification_preferences FROM anon, authenticated;
GRANT SELECT, DELETE ON TABLE public.push_subscriptions TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.notification_preferences TO authenticated;
GRANT ALL ON TABLE public.push_subscriptions, public.notification_preferences TO service_role;

DROP POLICY IF EXISTS push_subscriptions_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_own ON public.push_subscriptions
  FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS notification_preferences_own ON public.notification_preferences;
CREATE POLICY notification_preferences_own ON public.notification_preferences
  FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- ── Push each new notification at once ──────────────────────
CREATE OR REPLACE FUNCTION public.push_new_notification()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_base TEXT;
  v_secret TEXT;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = NEW.user_id) THEN
    RETURN NEW;
  END IF;
  SELECT decrypted_secret INTO v_base FROM vault.decrypted_secrets WHERE name = 'app_base_url';
  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'automation_cron_secret';
  IF v_base IS NULL OR v_secret IS NULL THEN RETURN NEW; END IF;
  PERFORM net.http_post(
    url := rtrim(v_base, '/') || '/api/push/notify',
    body := jsonb_build_object('notification_id', NEW.id),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    timeout_milliseconds := 5000
  );
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  -- A push problem must never block the notification itself.
  RAISE WARNING 'push for notification % failed: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.push_new_notification() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.push_new_notification() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS push_notification ON public.notifications;
CREATE TRIGGER push_notification AFTER INSERT ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.push_new_notification();

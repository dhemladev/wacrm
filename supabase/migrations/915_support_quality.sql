-- ============================================================
-- 915: Business hours, SLA alerts, CSAT (fork-only)
--
--   account_support_settings  one row per account: business hours
--                             (time zone, weekly open/close, holidays),
--                             the away message, SLA alerts (uses the
--                             existing accounts.reply_target_minutes),
--                             and the CSAT question. Members read;
--                             owners/admins edit.
--   conversations             away_sent_at, sla_alerted_at and
--                             csat_requested_at, so each is sent once.
--   conversation_ratings      CSAT answers (1 unhappy, 2 okay, 3 happy).
--                             Members read; the server writes.
--   notifications.type        gains 'sla_breach' (pushed to phones by
--                             the 914 trigger).
--   csat_report(from, to)     CSAT for the dashboard, RLS-scoped.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.account_support_settings (
  account_id          UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  timezone            TEXT NOT NULL DEFAULT 'Asia/Kolkata' CHECK (length(timezone) BETWEEN 1 AND 64),
  hours_enabled       BOOLEAN NOT NULL DEFAULT FALSE,
  -- {"mon":[{"open":"09:30","close":"18:30"}], "sun":[]} — days missing = closed
  weekly              JSONB NOT NULL DEFAULT '{"mon":[{"open":"09:30","close":"18:30"}],"tue":[{"open":"09:30","close":"18:30"}],"wed":[{"open":"09:30","close":"18:30"}],"thu":[{"open":"09:30","close":"18:30"}],"fri":[{"open":"09:30","close":"18:30"}],"sat":[{"open":"10:00","close":"14:00"}],"sun":[]}'::jsonb
                      CHECK (jsonb_typeof(weekly) = 'object'),
  holidays            DATE[] NOT NULL DEFAULT '{}' CHECK (cardinality(holidays) <= 100),
  away_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  away_message        TEXT NOT NULL DEFAULT 'Thanks for your message! We are closed right now and will reply as soon as we are back.'
                      CHECK (length(btrim(away_message)) BETWEEN 1 AND 1000),
  away_cooldown_hours INT NOT NULL DEFAULT 12 CHECK (away_cooldown_hours BETWEEN 1 AND 168),
  sla_enabled         BOOLEAN NOT NULL DEFAULT FALSE,
  sla_notify_admins   BOOLEAN NOT NULL DEFAULT TRUE,
  csat_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  csat_question       TEXT NOT NULL DEFAULT 'How did we do? Please rate your chat with us.'
                      CHECK (length(btrim(csat_question)) BETWEEN 1 AND 500),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.account_support_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_support_settings FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.account_support_settings TO authenticated;
GRANT ALL ON TABLE public.account_support_settings TO service_role;
DROP POLICY IF EXISTS support_settings_select ON public.account_support_settings;
CREATE POLICY support_settings_select ON public.account_support_settings FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS support_settings_insert ON public.account_support_settings;
CREATE POLICY support_settings_insert ON public.account_support_settings FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS support_settings_update ON public.account_support_settings;
CREATE POLICY support_settings_update ON public.account_support_settings FOR UPDATE
  USING (is_account_member(account_id, 'admin')) WITH CHECK (is_account_member(account_id, 'admin'));

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS away_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sla_alerted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS csat_requested_at TIMESTAMPTZ;

-- Open chats waiting on a reply, for the SLA sweep.
CREATE INDEX IF NOT EXISTS conversations_waiting_reply
  ON public.conversations(account_id, last_inbound_at)
  WHERE status = 'open';
CREATE INDEX IF NOT EXISTS conversations_recently_closed
  ON public.conversations(closed_at)
  WHERE status = 'closed';

CREATE TABLE IF NOT EXISTS public.conversation_ratings (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  contact_id      UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  agent_id        UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  rating          SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 3),
  requested_at    TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (conversation_id, requested_at)
);
CREATE INDEX IF NOT EXISTS conversation_ratings_account ON public.conversation_ratings(account_id, created_at);

ALTER TABLE public.conversation_ratings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.conversation_ratings FROM anon, authenticated;
GRANT SELECT ON TABLE public.conversation_ratings TO authenticated;
GRANT ALL ON TABLE public.conversation_ratings TO service_role;
DROP POLICY IF EXISTS conversation_ratings_select ON public.conversation_ratings;
CREATE POLICY conversation_ratings_select ON public.conversation_ratings FOR SELECT
  USING (is_account_member(account_id));

-- notifications.type: allow SLA alerts.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.notifications'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%type%'
  LOOP
    EXECUTE format('ALTER TABLE public.notifications DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (type IN ('conversation_assigned', 'sla_breach'));

-- CSAT for the dashboard (RLS applies: SECURITY INVOKER).
CREATE OR REPLACE FUNCTION public.csat_report(p_from TIMESTAMPTZ, p_to TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH r AS (
    SELECT cr.rating, cr.agent_id
    FROM public.conversation_ratings cr
    WHERE cr.created_at >= p_from AND cr.created_at < p_to
  ),
  per_agent AS (
    SELECT r.agent_id,
           COALESCE(NULLIF(p.full_name, ''), p.email, 'Unassigned') AS name,
           count(*) AS total,
           count(*) FILTER (WHERE r.rating = 3) AS happy
    FROM r LEFT JOIN public.profiles p ON p.user_id = r.agent_id
    GROUP BY r.agent_id, p.full_name, p.email
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM r),
    'happy', (SELECT count(*) FROM r WHERE rating = 3),
    'okay', (SELECT count(*) FROM r WHERE rating = 2),
    'unhappy', (SELECT count(*) FROM r WHERE rating = 1),
    'agents', COALESCE((SELECT jsonb_agg(jsonb_build_object('agent_id', agent_id, 'name', name, 'total', total, 'happy', happy)
                                         ORDER BY total DESC) FROM per_agent), '[]'::jsonb)
  );
$$;
REVOKE ALL ON FUNCTION public.csat_report(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.csat_report(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;

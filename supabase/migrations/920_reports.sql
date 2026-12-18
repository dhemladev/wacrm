-- ============================================================
-- 920: Reports & weekly summary (fork-only)
--
-- conversations.opened_at / assigned_at / team_joined_at
--     kept by a trigger, so resolution time and team waiting time can
--     be measured (chats are long-lived: one per contact and number).
-- agent_online_seconds
--     time online per member per day (from the presence heartbeat).
-- report_conversations / report_agents / report_broadcasts / report_teams
--     JSON for the Reports page. Service role only: the API checks the
--     caller's access first and always passes their own account.
-- notifications.type 'weekly_report' + notification_preferences.weekly_report
-- accounts.weekly_report_week   claim so each workspace gets one per week.
-- plans.features.reports        on for every plan.
-- ============================================================

-- ---- chat timing -------------------------------------------
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS opened_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS team_joined_at TIMESTAMPTZ;
UPDATE public.conversations SET opened_at = created_at WHERE opened_at IS NULL;
UPDATE public.conversations SET assigned_at = COALESCE(first_inbound_at, created_at)
  WHERE assigned_at IS NULL AND assigned_agent_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.track_conversation_times()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.opened_at := COALESCE(NEW.opened_at, NEW.created_at, NOW());
    IF NEW.assigned_agent_id IS NOT NULL THEN NEW.assigned_at := COALESCE(NEW.assigned_at, NOW()); END IF;
    IF NEW.team_id IS NOT NULL THEN NEW.team_joined_at := COALESCE(NEW.team_joined_at, NOW()); END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'closed' AND NEW.status IS DISTINCT FROM 'closed' THEN
    NEW.opened_at := NOW();
  END IF;
  IF NEW.assigned_agent_id IS DISTINCT FROM OLD.assigned_agent_id THEN
    NEW.assigned_at := CASE WHEN NEW.assigned_agent_id IS NULL THEN NULL ELSE NOW() END;
  END IF;
  IF NEW.team_id IS DISTINCT FROM OLD.team_id THEN
    NEW.team_joined_at := CASE WHEN NEW.team_id IS NULL THEN NULL ELSE NOW() END;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS track_conversation_times ON public.conversations;
CREATE TRIGGER track_conversation_times BEFORE INSERT OR UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.track_conversation_times();

CREATE INDEX IF NOT EXISTS conversations_closed_at ON public.conversations(account_id, closed_at) WHERE closed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_conversation_created ON public.messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS broadcast_recipients_wamid ON public.broadcast_recipients(whatsapp_message_id) WHERE whatsapp_message_id IS NOT NULL;

-- ---- time online --------------------------------------------
CREATE TABLE IF NOT EXISTS public.agent_online_seconds (
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  seconds     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, user_id, day)
);
ALTER TABLE public.agent_online_seconds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_online_seconds FROM anon, authenticated;
GRANT ALL ON TABLE public.agent_online_seconds TO service_role;

-- The heartbeat now also adds the time since the last online beat.
CREATE OR REPLACE FUNCTION public.touch_presence(p_status TEXT DEFAULT 'online')
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
  v_prev RECORD;
  v_gap INTEGER;
  v_tz TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('online', 'away') THEN
    RAISE EXCEPTION 'Invalid presence status: %', p_status USING ERRCODE = '22023';
  END IF;
  SELECT account_id INTO v_account_id FROM profiles WHERE user_id = auth.uid();
  IF v_account_id IS NULL THEN
    RAISE EXCEPTION 'No account for caller' USING ERRCODE = '22023';
  END IF;

  SELECT status, last_seen_at, account_id INTO v_prev FROM member_presence WHERE user_id = auth.uid();
  IF FOUND AND v_prev.status = 'online' AND p_status = 'online' AND v_prev.account_id = v_account_id THEN
    v_gap := LEAST(EXTRACT(EPOCH FROM (now() - v_prev.last_seen_at))::INTEGER, 75);
    IF v_gap > 0 THEN
      SELECT COALESCE(NULLIF(timezone, ''), 'Asia/Kolkata') INTO v_tz FROM account_support_settings WHERE account_id = v_account_id;
      INSERT INTO agent_online_seconds (account_id, user_id, day, seconds)
      VALUES (v_account_id, auth.uid(), (now() AT TIME ZONE COALESCE(v_tz, 'Asia/Kolkata'))::date, v_gap)
      ON CONFLICT (account_id, user_id, day) DO UPDATE SET seconds = agent_online_seconds.seconds + EXCLUDED.seconds;
    END IF;
  END IF;

  INSERT INTO member_presence (user_id, account_id, status, last_seen_at)
  VALUES (auth.uid(), v_account_id, p_status, now())
  ON CONFLICT (user_id) DO UPDATE
    SET status = excluded.status, last_seen_at = now(), account_id = excluded.account_id;
END;
$$;

-- ---- weekly summary -----------------------------------------
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (type IN ('conversation_assigned', 'sla_breach', 'weekly_report'));
ALTER TABLE public.notification_preferences ADD COLUMN IF NOT EXISTS weekly_report BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS weekly_report_week DATE;

-- ---- helpers ------------------------------------------------
-- Median / 90th percentile of seconds as {count, median_s, p90_s}.
CREATE OR REPLACE FUNCTION public.report_stats(p_values DOUBLE PRECISION[])
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT jsonb_build_object(
    'count', COALESCE(array_length(p_values, 1), 0),
    'median_s', (SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY v))::bigint FROM unnest(p_values) v),
    'p90_s', (SELECT round(percentile_cont(0.9) WITHIN GROUP (ORDER BY v))::bigint FROM unnest(p_values) v)
  );
$$;

-- Each customer "waiting run" (first customer message after a reply or
-- at the start) and the first agent reply after it.
CREATE OR REPLACE FUNCTION public.report_reply_times(p_account UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ, p_config UUID, p_team UUID)
RETURNS TABLE (conversation_id UUID, asked_at TIMESTAMPTZ, replied_at TIMESTAMPTZ, agent_id UUID)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH convs AS (
    SELECT c.id FROM conversations c
    WHERE c.account_id = p_account
      AND (p_config IS NULL OR c.whatsapp_config_id = p_config)
      AND (p_team IS NULL OR c.team_id = p_team)
  ), m AS (
    SELECT msg.conversation_id, msg.sender_type, msg.created_at,
           lag(msg.sender_type) OVER (PARTITION BY msg.conversation_id ORDER BY msg.created_at) AS prev
    FROM messages msg
    WHERE msg.conversation_id IN (SELECT id FROM convs)
      AND msg.created_at >= p_from - interval '1 day' AND msg.created_at < p_to
  )
  SELECT s.conversation_id, s.created_at, r.created_at, r.sender_id
  FROM m s
  LEFT JOIN LATERAL (
    SELECT x.created_at, x.sender_id FROM messages x
    WHERE x.conversation_id = s.conversation_id AND x.sender_type = 'agent' AND x.created_at > s.created_at
    ORDER BY x.created_at LIMIT 1
  ) r ON TRUE
  WHERE s.sender_type = 'customer' AND (s.prev IS NULL OR s.prev <> 'customer')
    AND s.created_at >= p_from AND s.created_at < p_to;
$$;

-- ---- report: conversations ----------------------------------
CREATE OR REPLACE FUNCTION public.report_conversations(
  p_account UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ, p_tz TEXT,
  p_config UUID DEFAULT NULL, p_team UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
DECLARE
  v_tz TEXT := COALESCE(NULLIF(p_tz, ''), 'Asia/Kolkata');
  v JSONB;
BEGIN
  WITH convs AS (
    SELECT * FROM conversations c
    WHERE c.account_id = p_account
      AND (p_config IS NULL OR c.whatsapp_config_id = p_config)
      AND (p_team IS NULL OR c.team_id = p_team)
  ), msgs AS (
    SELECT m.sender_type, m.created_at, m.conversation_id FROM messages m
    WHERE m.conversation_id IN (SELECT id FROM convs) AND m.created_at >= p_from AND m.created_at < p_to
  ), started AS (
    -- a chat "starts" when it is created or reopened in the range
    SELECT id, opened_at FROM convs WHERE opened_at >= p_from AND opened_at < p_to
  ), closed AS (
    SELECT id, closed_at, opened_at FROM convs WHERE closed_at >= p_from AND closed_at < p_to
  ), replies AS (
    SELECT * FROM report_reply_times(p_account, p_from, p_to, p_config, p_team)
  ), days AS (
    SELECT generate_series((p_from AT TIME ZONE v_tz)::date, ((p_to - interval '1 second') AT TIME ZONE v_tz)::date, interval '1 day')::date AS day
  )
  SELECT jsonb_build_object(
    'totals', jsonb_build_object(
      'started', (SELECT count(*) FROM started),
      'closed', (SELECT count(*) FROM closed),
      'open_now', (SELECT count(*) FROM convs WHERE status <> 'closed'),
      'messages_in', (SELECT count(*) FROM msgs WHERE sender_type = 'customer'),
      'messages_out', (SELECT count(*) FROM msgs WHERE sender_type = 'agent'),
      'messages_bot', (SELECT count(*) FROM msgs WHERE sender_type = 'bot'),
      'unanswered', (SELECT count(*) FROM replies WHERE replied_at IS NULL)
    ),
    'first_reply', report_stats(ARRAY(SELECT EXTRACT(EPOCH FROM (replied_at - asked_at)) FROM replies WHERE replied_at IS NOT NULL)),
    'resolution', report_stats(ARRAY(SELECT EXTRACT(EPOCH FROM (closed_at - opened_at)) FROM closed WHERE opened_at IS NOT NULL AND closed_at >= opened_at)),
    'daily', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'day', d.day,
        'started', (SELECT count(*) FROM started s WHERE (s.opened_at AT TIME ZONE v_tz)::date = d.day),
        'closed', (SELECT count(*) FROM closed c WHERE (c.closed_at AT TIME ZONE v_tz)::date = d.day),
        'messages_in', (SELECT count(*) FROM msgs m WHERE m.sender_type = 'customer' AND (m.created_at AT TIME ZONE v_tz)::date = d.day)
      ) ORDER BY d.day) FROM days d
    ), '[]'::jsonb),
    'heatmap', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('dow', dow, 'hour', hr, 'count', n))
      FROM (
        SELECT EXTRACT(DOW FROM created_at AT TIME ZONE v_tz)::int AS dow,
               EXTRACT(HOUR FROM created_at AT TIME ZONE v_tz)::int AS hr, count(*) AS n
        FROM msgs WHERE sender_type = 'customer' GROUP BY 1, 2
      ) h
    ), '[]'::jsonb),
    'by_number', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', whatsapp_config_id, 'count', n) ORDER BY n DESC)
      FROM (SELECT c.whatsapp_config_id, count(*) n FROM started s JOIN convs c ON c.id = s.id GROUP BY 1) x
    ), '[]'::jsonb),
    'by_team', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', team_id, 'count', n) ORDER BY n DESC)
      FROM (SELECT c.team_id, count(*) n FROM started s JOIN convs c ON c.id = s.id GROUP BY 1) x
    ), '[]'::jsonb),
    'by_tag', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'count', n) ORDER BY n DESC)
      FROM (
        SELECT t.id, t.name, count(*) n
        FROM started s JOIN convs c ON c.id = s.id
        JOIN contact_tags ct ON ct.contact_id = c.contact_id
        JOIN tags t ON t.id = ct.tag_id AND t.account_id = p_account
        GROUP BY 1, 2 ORDER BY n DESC LIMIT 10
      ) x
    ), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END;
$$;

-- ---- report: agents -----------------------------------------
CREATE OR REPLACE FUNCTION public.report_agents(
  p_account UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ, p_tz TEXT,
  p_config UUID DEFAULT NULL, p_team UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH convs AS (
    SELECT id, assigned_agent_id, closed_at FROM conversations c
    WHERE c.account_id = p_account
      AND (p_config IS NULL OR c.whatsapp_config_id = p_config)
      AND (p_team IS NULL OR c.team_id = p_team)
  ), sent AS (
    SELECT m.sender_id, m.conversation_id FROM messages m
    WHERE m.conversation_id IN (SELECT id FROM convs) AND m.sender_type = 'agent'
      AND m.created_at >= p_from AND m.created_at < p_to AND m.sender_id IS NOT NULL
  ), replies AS (
    SELECT * FROM report_reply_times(p_account, p_from, p_to, p_config, p_team) WHERE replied_at IS NOT NULL
  ), people AS (
    SELECT p.user_id, p.full_name, p.account_role FROM profiles p
    WHERE p.account_id = p_account AND p.account_role <> 'viewer'
      AND (p_team IS NULL OR EXISTS (SELECT 1 FROM team_members tm WHERE tm.team_id = p_team AND tm.user_id = p.user_id))
  )
  SELECT COALESCE(jsonb_agg(row ORDER BY (row->>'messages')::int DESC, row->>'name'), '[]'::jsonb)
  FROM (
    SELECT jsonb_build_object(
      'user_id', pe.user_id,
      'name', COALESCE(pe.full_name, ''),
      'chats', (SELECT count(DISTINCT conversation_id) FROM sent s WHERE s.sender_id = pe.user_id),
      'messages', (SELECT count(*) FROM sent s WHERE s.sender_id = pe.user_id),
      'first_reply', report_stats(ARRAY(SELECT EXTRACT(EPOCH FROM (replied_at - asked_at)) FROM replies r WHERE r.agent_id = pe.user_id)),
      'closed', (SELECT count(*) FROM convs c WHERE c.assigned_agent_id = pe.user_id AND c.closed_at >= p_from AND c.closed_at < p_to),
      'open_now', (SELECT count(*) FROM conversations c WHERE c.account_id = p_account AND c.assigned_agent_id = pe.user_id AND c.status <> 'closed'),
      'csat_count', (SELECT count(*) FROM conversation_ratings r WHERE r.account_id = p_account AND r.agent_id = pe.user_id AND r.created_at >= p_from AND r.created_at < p_to),
      'csat_happy', (SELECT count(*) FROM conversation_ratings r WHERE r.account_id = p_account AND r.agent_id = pe.user_id AND r.rating = 3 AND r.created_at >= p_from AND r.created_at < p_to),
      'online_seconds', (SELECT COALESCE(sum(seconds), 0) FROM agent_online_seconds o
                         WHERE o.account_id = p_account AND o.user_id = pe.user_id
                           AND o.day >= (p_from AT TIME ZONE COALESCE(NULLIF(p_tz, ''), 'Asia/Kolkata'))::date
                           AND o.day <= ((p_to - interval '1 second') AT TIME ZONE COALESCE(NULLIF(p_tz, ''), 'Asia/Kolkata'))::date)
    ) AS row
    FROM people pe
  ) x;
$$;

-- ---- report: broadcasts -------------------------------------
CREATE OR REPLACE FUNCTION public.report_broadcasts(p_account UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ, p_config UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', b.id, 'name', b.name, 'template_name', b.template_name, 'status', b.status,
    'created_at', b.created_at, 'whatsapp_config_id', b.whatsapp_config_id,
    'total', b.total_recipients, 'sent', b.sent_count, 'delivered', b.delivered_count,
    'read', b.read_count, 'replied', b.replied_count, 'failed', b.failed_count, 'clicked', b.clicked_count,
    'charged_paise', (
      SELECT sum(mc.amount_paise) FROM broadcast_recipients br
      JOIN message_charges mc ON mc.wamid = br.whatsapp_message_id AND mc.account_id = p_account
      WHERE br.broadcast_id = b.id
    )
  ) ORDER BY b.created_at DESC), '[]'::jsonb)
  FROM broadcasts b
  WHERE b.account_id = p_account AND b.created_at >= p_from AND b.created_at < p_to
    AND (p_config IS NULL OR b.whatsapp_config_id = p_config);
$$;

-- ---- report: teams ------------------------------------------
CREATE OR REPLACE FUNCTION public.report_teams(p_account UUID, p_from TIMESTAMPTZ, p_to TIMESTAMPTZ)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', t.id, 'name', t.name, 'routing', t.routing,
    'members', (SELECT count(*) FROM team_members tm WHERE tm.team_id = t.id),
    'queue_now', (SELECT count(*) FROM conversations c WHERE c.account_id = p_account AND c.team_id = t.id AND c.assigned_agent_id IS NULL AND c.status <> 'closed'),
    'open_now', (SELECT count(*) FROM conversations c WHERE c.account_id = p_account AND c.team_id = t.id AND c.status <> 'closed'),
    'started', (SELECT count(*) FROM conversations c WHERE c.account_id = p_account AND c.team_id = t.id AND c.opened_at >= p_from AND c.opened_at < p_to),
    'closed', (SELECT count(*) FROM conversations c WHERE c.account_id = p_account AND c.team_id = t.id AND c.closed_at >= p_from AND c.closed_at < p_to),
    'wait', report_stats(ARRAY(
      SELECT EXTRACT(EPOCH FROM (c.assigned_at - GREATEST(c.team_joined_at, c.opened_at)))
      FROM conversations c
      WHERE c.account_id = p_account AND c.team_id = t.id
        AND c.assigned_at >= p_from AND c.assigned_at < p_to
        AND c.assigned_at >= GREATEST(c.team_joined_at, c.opened_at)
    ))
  ) ORDER BY t.name), '[]'::jsonb)
  FROM teams t WHERE t.account_id = p_account;
$$;

DO $$
DECLARE f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.report_reply_times(uuid, timestamptz, timestamptz, uuid, uuid)',
    'public.report_conversations(uuid, timestamptz, timestamptz, text, uuid, uuid)',
    'public.report_agents(uuid, timestamptz, timestamptz, text, uuid, uuid)',
    'public.report_broadcasts(uuid, timestamptz, timestamptz, uuid)',
    'public.report_teams(uuid, timestamptz, timestamptz)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- ---- plan feature -------------------------------------------
UPDATE public.plans
SET features = features || jsonb_build_object('reports', TRUE)
WHERE NOT (features ? 'reports');

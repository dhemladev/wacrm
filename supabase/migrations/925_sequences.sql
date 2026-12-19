-- ============================================================
-- 925: Drip sequences (fork-only).
--
-- sequences             a named series of timed messages
-- sequence_steps        each message: delay, optional time of day,
--                       condition (always / no reply / not clicked),
--                       template or (inside 24 h) free text
-- sequence_enrollments  one contact going through one sequence
-- sequence_sends        each attempt, linked to the WhatsApp message id
--
-- Replies and opt-outs stop enrollments in the database (triggers on
-- messages and contact_tags), so no code path can forget them. The cron
-- claims due enrollments with claim_sequence_enrollments().
-- Members read; the app writes with the service role after checking
-- admin or automations_manage.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.sequences (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id             UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name                   TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  description            TEXT CHECK (description IS NULL OR char_length(description) <= 500),
  status                 TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused')),
  stop_on_reply          BOOLEAN NOT NULL DEFAULT TRUE,
  stop_tag_id            UUID REFERENCES public.tags(id) ON DELETE SET NULL,
  allow_reenrol          BOOLEAN NOT NULL DEFAULT FALSE,
  quiet_start            SMALLINT CHECK (quiet_start IS NULL OR quiet_start BETWEEN 0 AND 23),
  quiet_end              SMALLINT CHECK (quiet_end IS NULL OR quiet_end BETWEEN 0 AND 23),
  whatsapp_config_id     UUID REFERENCES public.whatsapp_config(id) ON DELETE SET NULL,
  segment_id             UUID REFERENCES public.contact_segments(id) ON DELETE SET NULL,
  auto_enrol             BOOLEAN NOT NULL DEFAULT FALSE,
  auto_enrol_checked_at  TIMESTAMPTZ,
  created_by             UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS sequences_account_name ON public.sequences(account_id, lower(name));

CREATE TABLE IF NOT EXISTS public.sequence_steps (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  sequence_id        UUID NOT NULL REFERENCES public.sequences(id) ON DELETE CASCADE,
  position           INTEGER NOT NULL CHECK (position BETWEEN 1 AND 30),
  delay_amount       INTEGER NOT NULL DEFAULT 1 CHECK (delay_amount BETWEEN 0 AND 10000),
  delay_unit         TEXT NOT NULL DEFAULT 'days' CHECK (delay_unit IN ('minutes', 'hours', 'days')),
  send_at_minute     SMALLINT CHECK (send_at_minute IS NULL OR send_at_minute BETWEEN 0 AND 1439),
  condition          TEXT NOT NULL DEFAULT 'always' CHECK (condition IN ('always', 'no_reply', 'not_clicked')),
  kind               TEXT NOT NULL DEFAULT 'template' CHECK (kind IN ('template', 'text')),
  template_name      TEXT,
  template_language  TEXT,
  variables          JSONB NOT NULL DEFAULT '[]'::jsonb,
  text               TEXT CHECK (text IS NULL OR char_length(text) <= 4096),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (kind <> 'template' OR template_name IS NOT NULL),
  CHECK (kind <> 'text' OR text IS NOT NULL),
  UNIQUE (sequence_id, position)
);

CREATE TABLE IF NOT EXISTS public.sequence_enrollments (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  sequence_id    UUID NOT NULL REFERENCES public.sequences(id) ON DELETE CASCADE,
  contact_id     UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'stopped')),
  next_position  INTEGER NOT NULL DEFAULT 1,
  next_run_at    TIMESTAMPTZ,
  attempts       SMALLINT NOT NULL DEFAULT 0,
  locked_until   TIMESTAMPTZ,
  source         TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'segment', 'automation', 'api')),
  stop_reason    TEXT CHECK (stop_reason IS NULL OR stop_reason IN ('replied', 'opted_out', 'tag', 'manual', 'automation', 'failed', 'paused_contact')),
  enrolled_by    UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  enrolled_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_sent_at   TIMESTAMPTZ,
  finished_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS sequence_enrollments_one_active
  ON public.sequence_enrollments(sequence_id, contact_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS sequence_enrollments_due
  ON public.sequence_enrollments(next_run_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS sequence_enrollments_contact ON public.sequence_enrollments(contact_id, status);
CREATE INDEX IF NOT EXISTS sequence_enrollments_sequence ON public.sequence_enrollments(sequence_id, status);

CREATE TABLE IF NOT EXISTS public.sequence_sends (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  sequence_id      UUID NOT NULL REFERENCES public.sequences(id) ON DELETE CASCADE,
  enrollment_id    UUID NOT NULL REFERENCES public.sequence_enrollments(id) ON DELETE CASCADE,
  step_id          UUID REFERENCES public.sequence_steps(id) ON DELETE SET NULL,
  position         INTEGER NOT NULL,
  contact_id       UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  conversation_id  UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  message_id       TEXT,
  status           TEXT NOT NULL CHECK (status IN ('sent', 'skipped', 'failed')),
  detail           TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sequence_sends_sequence ON public.sequence_sends(sequence_id, position);
CREATE INDEX IF NOT EXISTS sequence_sends_enrollment ON public.sequence_sends(enrollment_id);
CREATE INDEX IF NOT EXISTS sequence_sends_message ON public.sequence_sends(message_id) WHERE message_id IS NOT NULL;

-- RLS: members read; writes go through the API with the service role.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['sequences', 'sequence_steps', 'sequence_enrollments', 'sequence_sends'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (is_account_member(account_id, ''viewer''))', t || '_select', t);
  END LOOP;
END $$;

-- Replies stop enrollments in sequences that stop on reply.
CREATE OR REPLACE FUNCTION public.sequences_stop_on_reply()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.sender_type <> 'customer' THEN
    RETURN NEW;
  END IF;
  UPDATE public.sequence_enrollments e
  SET status = 'stopped', stop_reason = 'replied', finished_at = NOW(), next_run_at = NULL
  FROM public.conversations c, public.sequences s
  WHERE c.id = NEW.conversation_id
    AND e.contact_id = c.contact_id
    AND e.account_id = c.account_id
    AND e.status = 'active'
    AND s.id = e.sequence_id
    AND s.stop_on_reply;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.sequences_stop_on_reply() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sequences_stop_on_reply() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS sequences_stop_on_reply ON public.messages;
CREATE TRIGGER sequences_stop_on_reply AFTER INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.sender_type = 'customer') EXECUTE FUNCTION public.sequences_stop_on_reply();

-- The opt-out tag (STOP) stops every sequence; a sequence's stop tag stops that one.
CREATE OR REPLACE FUNCTION public.sequences_stop_on_tag()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name TEXT;
BEGIN
  SELECT name INTO v_name FROM public.tags WHERE id = NEW.tag_id;
  IF lower(v_name) = 'opted-out' THEN
    UPDATE public.sequence_enrollments
    SET status = 'stopped', stop_reason = 'opted_out', finished_at = NOW(), next_run_at = NULL
    WHERE contact_id = NEW.contact_id AND status = 'active';
  ELSE
    UPDATE public.sequence_enrollments e
    SET status = 'stopped', stop_reason = 'tag', finished_at = NOW(), next_run_at = NULL
    FROM public.sequences s
    WHERE e.contact_id = NEW.contact_id AND e.status = 'active'
      AND s.id = e.sequence_id AND s.stop_tag_id = NEW.tag_id;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.sequences_stop_on_tag() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sequences_stop_on_tag() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS sequences_stop_on_tag ON public.contact_tags;
CREATE TRIGGER sequences_stop_on_tag AFTER INSERT ON public.contact_tags
  FOR EACH ROW EXECUTE FUNCTION public.sequences_stop_on_tag();

-- Cron: claim due enrollments of active sequences (5-minute lease).
CREATE OR REPLACE FUNCTION public.claim_sequence_enrollments(p_limit INTEGER)
RETURNS SETOF public.sequence_enrollments
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.sequence_enrollments e
  SET locked_until = NOW() + INTERVAL '5 minutes'
  WHERE e.id IN (
    SELECT x.id
    FROM public.sequence_enrollments x
    JOIN public.sequences s ON s.id = x.sequence_id
    WHERE x.status = 'active'
      AND s.status = 'active'
      AND x.next_run_at <= NOW()
      AND (x.locked_until IS NULL OR x.locked_until < NOW())
    ORDER BY x.next_run_at
    LIMIT LEAST(GREATEST(p_limit, 1), 500)
    FOR UPDATE OF x SKIP LOCKED
  )
  RETURNING e.*;
$$;
ALTER FUNCTION public.claim_sequence_enrollments(INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_sequence_enrollments(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_sequence_enrollments(INTEGER) TO service_role;

-- Per-step results (runs with the caller's rights, so RLS applies).
CREATE OR REPLACE FUNCTION public.sequence_step_stats(p_sequence_id UUID)
RETURNS TABLE ("position" INTEGER, sent BIGINT, delivered BIGINT, "read" BIGINT, replied BIGINT, clicked BIGINT, skipped BIGINT, failed BIGINT)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT s.position,
         COUNT(*) FILTER (WHERE s.status = 'sent'),
         COUNT(*) FILTER (WHERE s.status = 'sent' AND m.status IN ('delivered', 'read')),
         COUNT(*) FILTER (WHERE s.status = 'sent' AND m.status = 'read'),
         COUNT(*) FILTER (WHERE s.status = 'sent' AND EXISTS (
           SELECT 1 FROM public.messages r
           WHERE r.conversation_id = s.conversation_id AND r.sender_type = 'customer' AND r.created_at > s.created_at)),
         COUNT(*) FILTER (WHERE s.status = 'sent' AND EXISTS (
           SELECT 1 FROM public.tracked_links l WHERE l.whatsapp_message_id = s.message_id AND l.clicks > 0)),
         COUNT(*) FILTER (WHERE s.status = 'skipped'),
         COUNT(*) FILTER (WHERE s.status = 'failed')
  FROM public.sequence_sends s
  LEFT JOIN public.messages m ON m.message_id = s.message_id AND m.conversation_id = s.conversation_id
  WHERE s.sequence_id = p_sequence_id
  GROUP BY s.position
  ORDER BY s.position;
$$;
REVOKE ALL ON FUNCTION public.sequence_step_stats(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sequence_step_stats(UUID) TO authenticated, service_role;

-- Audit
DO $$
BEGIN
  DROP TRIGGER IF EXISTS audit_changes ON public.sequences;
  CREATE TRIGGER audit_changes AFTER INSERT OR UPDATE OR DELETE ON public.sequences
    FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('sequence');
END $$;

-- Plan feature: off on Starter.
UPDATE public.plans
SET features = features || jsonb_build_object('sequences', code <> 'starter')
WHERE NOT (features ? 'sequences');

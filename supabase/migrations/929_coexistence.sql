-- ============================================================
-- 929: Coexistence — WhatsApp Business app + WACRM on one number (fork-only).
-- Built switched off: needs Tech Provider approval, EMBEDDED_SIGNUP_ENABLED,
-- COEXISTENCE_ENABLED=true and the plan feature `coexistence`.
--
-- whatsapp_config.coexistence (+ sync request ids / history progress)
-- messages.sent_from_phone   echo of a message the business sent from the app
-- messages.imported          past message from the history sync: no
--                            conversation times, no sequence stops
-- coexistence_events         raw smb_message_echoes / history /
--                            smb_app_state_sync webhooks, captured first and
--                            processed by the cron (history can be huge)
-- ============================================================

ALTER TABLE public.whatsapp_config
  ADD COLUMN IF NOT EXISTS coexistence BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS coexistence_onboarded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS contacts_sync_request_id TEXT,
  ADD COLUMN IF NOT EXISTS history_sync_request_id TEXT,
  ADD COLUMN IF NOT EXISTS history_sync_status TEXT
    CHECK (history_sync_status IS NULL OR history_sync_status IN ('requested', 'running', 'done', 'declined', 'failed')),
  ADD COLUMN IF NOT EXISTS history_sync_progress INTEGER
    CHECK (history_sync_progress IS NULL OR history_sync_progress BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS coexistence_sync_error TEXT;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS sent_from_phone BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS imported BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS public.coexistence_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  config_id     UUID NOT NULL REFERENCES public.whatsapp_config(id) ON DELETE CASCADE,
  field         TEXT NOT NULL CHECK (field IN ('smb_message_echoes', 'history', 'smb_app_state_sync')),
  payload       JSONB NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0,
  processed_at  TIMESTAMPTZ,
  error         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS coexistence_events_pending ON public.coexistence_events(created_at) WHERE processed_at IS NULL;

ALTER TABLE public.coexistence_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.coexistence_events FROM anon, authenticated;
GRANT ALL ON TABLE public.coexistence_events TO service_role;
-- No client policies: only the server reads and writes these.

-- Imported history must not move conversation reply times or stop sequences.
DROP TRIGGER IF EXISTS messages_track_conversation_times ON public.messages;
CREATE TRIGGER messages_track_conversation_times
  AFTER INSERT OR UPDATE OF status ON public.messages
  FOR EACH ROW WHEN (NOT NEW.imported)
  EXECUTE FUNCTION public.track_conversation_message_times();

DROP TRIGGER IF EXISTS sequences_stop_on_reply ON public.messages;
CREATE TRIGGER sequences_stop_on_reply
  AFTER INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.sender_type = 'customer' AND NOT NEW.imported)
  EXECUTE FUNCTION public.sequences_stop_on_reply();

-- Old events are cleared after 30 days.
CREATE OR REPLACE FUNCTION public.prune_coexistence_events()
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM public.coexistence_events WHERE created_at < NOW() - INTERVAL '30 days';
$$;
ALTER FUNCTION public.prune_coexistence_events() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prune_coexistence_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_coexistence_events() TO service_role;

UPDATE public.plans
SET features = features || jsonb_build_object('coexistence', TRUE)
WHERE NOT (features ? 'coexistence');

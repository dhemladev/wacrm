-- ============================================================
-- 912: HubSpot / Zoho CRM / LeadSquared sync (fork-only)
--
--   plans.features          gains `crm_integrations`: off on Starter, on
--                           for every other plan (editable).
--   crm_connections         one connected CRM per provider per account.
--                           Member-readable, server-written.
--   crm_connection_secrets  the CRM keys / tokens, encrypted by the app.
--                           Service role only.
--   crm_links               WACRM contact ↔ CRM record id. Service only.
--   crm_sync_queue          work for the 5-minute cron: push a contact,
--                           or add a note (form submitted, deal won,
--                           store order, conversation closed). Filled by
--                           triggers for every active connection.
--                           Service role only.
-- ============================================================

UPDATE public.plans
SET features = features || jsonb_build_object('crm_integrations', code <> 'starter')
WHERE NOT (features ? 'crm_integrations');

CREATE TABLE IF NOT EXISTS public.crm_connections (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  provider      TEXT NOT NULL CHECK (provider IN ('hubspot', 'zoho', 'leadsquared')),
  display_name  TEXT NOT NULL DEFAULT '' CHECK (length(display_name) <= 200),
  settings      JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'error', 'disconnected')),
  last_sync_at  TIMESTAMPTZ,
  last_error    TEXT,
  synced_count  INT NOT NULL DEFAULT 0,
  created_by    UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS crm_connections_account_provider
  ON public.crm_connections(account_id, provider);

CREATE TABLE IF NOT EXISTS public.crm_connection_secrets (
  connection_id           UUID PRIMARY KEY REFERENCES public.crm_connections(id) ON DELETE CASCADE,
  credentials_enc         TEXT NOT NULL,
  access_token_enc        TEXT,
  access_token_expires_at TIMESTAMPTZ,
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.crm_links (
  connection_id UUID NOT NULL REFERENCES public.crm_connections(id) ON DELETE CASCADE,
  contact_id    UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  external_id   TEXT NOT NULL CHECK (length(external_id) <= 100),
  synced_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (connection_id, contact_id)
);

CREATE TABLE IF NOT EXISTS public.crm_sync_queue (
  id              BIGSERIAL PRIMARY KEY,
  account_id      UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  connection_id   UUID NOT NULL REFERENCES public.crm_connections(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('contact', 'note')),
  contact_id      UUID NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- One waiting contact push per contact: many edits become one call.
CREATE UNIQUE INDEX IF NOT EXISTS crm_sync_queue_one_contact
  ON public.crm_sync_queue(connection_id, contact_id) WHERE kind = 'contact';
CREATE INDEX IF NOT EXISTS crm_sync_queue_due ON public.crm_sync_queue(next_attempt_at);

-- ── Access ──────────────────────────────────────────────────
ALTER TABLE public.crm_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_connection_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_sync_queue ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.crm_connections, public.crm_connection_secrets, public.crm_links, public.crm_sync_queue
  FROM anon, authenticated;
GRANT SELECT ON TABLE public.crm_connections TO authenticated;
GRANT ALL ON TABLE public.crm_connections, public.crm_connection_secrets, public.crm_links, public.crm_sync_queue
  TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.crm_sync_queue_id_seq TO service_role;

DROP POLICY IF EXISTS crm_connections_select ON public.crm_connections;
CREATE POLICY crm_connections_select ON public.crm_connections FOR SELECT
  USING (is_account_member(account_id));

-- ── Plan check: connecting needs the plan; disconnecting always works ──
CREATE OR REPLACE FUNCTION public.enforce_plan_crm_connections()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status <> 'disconnected'
     AND (TG_OP = 'INSERT' OR OLD.status = 'disconnected')
     AND NOT public.account_has_feature(NEW.account_id, 'crm_integrations') THEN
    PERFORM public.raise_plan_error('CRM integrations', NEW.account_id);
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.enforce_plan_crm_connections() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_plan_crm_connections() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS enforce_plan ON public.crm_connections;
CREATE TRIGGER enforce_plan BEFORE INSERT OR UPDATE ON public.crm_connections
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_crm_connections();

-- ── Queueing ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.queue_crm_job(p_account UUID, p_kind TEXT, p_contact UUID, p_payload JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_account IS NULL OR p_contact IS NULL THEN RETURN; END IF;
  IF NOT public.account_has_feature(p_account, 'crm_integrations') THEN RETURN; END IF;
  INSERT INTO public.crm_sync_queue (account_id, connection_id, kind, contact_id, payload)
  SELECT p_account, c.id, p_kind, p_contact, COALESCE(p_payload, '{}'::jsonb)
  FROM public.crm_connections c
  WHERE c.account_id = p_account AND c.status <> 'disconnected'
  ON CONFLICT DO NOTHING;
END;
$$;
ALTER FUNCTION public.queue_crm_job(UUID, TEXT, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.queue_crm_job(UUID, TEXT, UUID, JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.crm_on_contact()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.name IS NOT DISTINCT FROM NEW.name
     AND OLD.email IS NOT DISTINCT FROM NEW.email AND OLD.phone IS NOT DISTINCT FROM NEW.phone THEN
    RETURN NEW;
  END IF;
  PERFORM public.queue_crm_job(NEW.account_id, 'contact', NEW.id, '{}'::jsonb);
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.crm_on_contact() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_on_contact() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_crm ON public.contacts;
CREATE TRIGGER queue_crm AFTER INSERT OR UPDATE OF name, email, phone ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.crm_on_contact();

CREATE OR REPLACE FUNCTION public.crm_on_contact_tag()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_contact UUID := COALESCE(NEW.contact_id, OLD.contact_id);
  v_account UUID;
BEGIN
  SELECT account_id INTO v_account FROM public.contacts WHERE id = v_contact;
  PERFORM public.queue_crm_job(v_account, 'contact', v_contact, '{}'::jsonb);
  RETURN NULL;
END;
$$;
ALTER FUNCTION public.crm_on_contact_tag() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_on_contact_tag() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_crm ON public.contact_tags;
CREATE TRIGGER queue_crm AFTER INSERT OR DELETE ON public.contact_tags
  FOR EACH ROW EXECUTE FUNCTION public.crm_on_contact_tag();

CREATE OR REPLACE FUNCTION public.crm_on_form_response()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_crm_job(NEW.account_id, 'note', NEW.contact_id,
    jsonb_build_object('type', 'form', 'form_response_id', NEW.id));
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.crm_on_form_response() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_on_form_response() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_crm ON public.form_responses;
CREATE TRIGGER queue_crm AFTER INSERT ON public.form_responses
  FOR EACH ROW EXECUTE FUNCTION public.crm_on_form_response();

CREATE OR REPLACE FUNCTION public.crm_on_deal()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'won' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'won') THEN
    PERFORM public.queue_crm_job(NEW.account_id, 'note', NEW.contact_id,
      jsonb_build_object('type', 'deal_won', 'deal_id', NEW.id));
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.crm_on_deal() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_on_deal() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_crm ON public.deals;
CREATE TRIGGER queue_crm AFTER INSERT OR UPDATE OF status ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.crm_on_deal();

CREATE OR REPLACE FUNCTION public.crm_on_store_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.contact_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.contact_id IS NOT DISTINCT FROM NEW.contact_id THEN RETURN NEW; END IF;
  PERFORM public.queue_crm_job(NEW.account_id, 'note', NEW.contact_id,
    jsonb_build_object('type', 'order', 'order_id', NEW.id));
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.crm_on_store_order() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_on_store_order() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_crm ON public.store_orders;
CREATE TRIGGER queue_crm AFTER INSERT OR UPDATE OF contact_id ON public.store_orders
  FOR EACH ROW EXECUTE FUNCTION public.crm_on_store_order();

CREATE OR REPLACE FUNCTION public.crm_on_conversation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed' THEN
    PERFORM public.queue_crm_job(NEW.account_id, 'note', NEW.contact_id,
      jsonb_build_object('type', 'conversation', 'conversation_id', NEW.id, 'closed_at', NOW()));
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.crm_on_conversation() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.crm_on_conversation() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_crm ON public.conversations;
CREATE TRIGGER queue_crm AFTER UPDATE OF status ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.crm_on_conversation();

-- Cron: lease a batch (10 minutes) so overlapping ticks skip it.
CREATE OR REPLACE FUNCTION public.claim_crm_jobs(p_limit INT DEFAULT 200)
RETURNS SETOF public.crm_sync_queue
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.crm_sync_queue q
  SET next_attempt_at = NOW() + interval '10 minutes'
  WHERE q.id IN (
    SELECT id FROM public.crm_sync_queue
    WHERE next_attempt_at <= NOW()
    ORDER BY id
    LIMIT LEAST(GREATEST(p_limit, 1), 500)
    FOR UPDATE SKIP LOCKED
  )
  RETURNING q.*;
$$;
ALTER FUNCTION public.claim_crm_jobs(INT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_crm_jobs(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_crm_jobs(INT) TO service_role;

-- "Sync all contacts now": queue every contact for one connection.
CREATE OR REPLACE FUNCTION public.queue_crm_full_sync(p_connection UUID)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_count INT;
BEGIN
  SELECT account_id INTO v_account FROM public.crm_connections
  WHERE id = p_connection AND status <> 'disconnected';
  IF v_account IS NULL THEN RETURN 0; END IF;
  INSERT INTO public.crm_sync_queue (account_id, connection_id, kind, contact_id)
  SELECT v_account, p_connection, 'contact', c.id
  FROM public.contacts c
  WHERE c.account_id = v_account
  ORDER BY c.created_at DESC
  LIMIT 20000
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
ALTER FUNCTION public.queue_crm_full_sync(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.queue_crm_full_sync(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.queue_crm_full_sync(UUID) TO service_role;

-- ============================================================
-- 911: Zapier / Pabbly / Sheets plumbing (fork-only)
--
--   webhook_outbox     events from changes made straight from the
--                      browser (new contacts, tags, deals) for the
--                      account's outgoing webhooks. Filled by triggers
--                      only when some active endpoint subscribes to the
--                      event; drained by the 5-minute cron through the
--                      normal signed delivery. Service role only.
--   inbound_webhooks   "lead capture" URLs: Zapier, Pabbly, Make, Google
--                      Sheets or a CRM POST a contact to WACRM. Only a
--                      SHA-256 hash of each URL's secret token is kept.
--                      Service role only (served through the app).
--                      Needs the existing `api` plan feature.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.webhook_outbox (
  id          BIGSERIAL PRIMARY KEY,
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  event       TEXT NOT NULL CHECK (length(event) <= 64),
  data        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS webhook_outbox_created ON public.webhook_outbox(created_at);

CREATE TABLE IF NOT EXISTS public.inbound_webhooks (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name             TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  token_hash       TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  token_hint       TEXT NOT NULL DEFAULT '' CHECK (length(token_hint) <= 8),
  tag_ids          UUID[] NOT NULL DEFAULT '{}',
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  last_received_at TIMESTAMPTZ,
  received_count   INT NOT NULL DEFAULT 0,
  last_error       TEXT,
  created_by       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS inbound_webhooks_account ON public.inbound_webhooks(account_id);

ALTER TABLE public.webhook_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inbound_webhooks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.webhook_outbox, public.inbound_webhooks FROM anon, authenticated;
GRANT ALL ON TABLE public.webhook_outbox, public.inbound_webhooks TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.webhook_outbox_id_seq TO service_role;
-- No policies: only the service role (which bypasses RLS) touches them.

-- Plan: creating an incoming webhook needs the API feature, like
-- outgoing webhooks and API keys (migration 901).
DROP TRIGGER IF EXISTS enforce_plan ON public.inbound_webhooks;
CREATE TRIGGER enforce_plan BEFORE INSERT ON public.inbound_webhooks
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_api();

-- ── Queueing ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.queue_webhook_event(p_account UUID, p_event TEXT, p_data JSONB)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_account IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.webhook_endpoints e
    WHERE e.account_id = p_account AND e.is_active AND e.events @> ARRAY[p_event]
  ) THEN
    RETURN;
  END IF;
  INSERT INTO public.webhook_outbox (account_id, event, data) VALUES (p_account, p_event, p_data);
END;
$$;
ALTER FUNCTION public.queue_webhook_event(UUID, TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.queue_webhook_event(UUID, TEXT, JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.webhooks_on_contact()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.queue_webhook_event(NEW.account_id, 'contact.created', jsonb_build_object(
    'contact_id', NEW.id,
    'name', NEW.name,
    'phone', NEW.phone,
    'email', NEW.email,
    'ad_headline', NEW.referral_source->>'headline',
    'created_at', NEW.created_at));
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.webhooks_on_contact() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.webhooks_on_contact() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_webhooks ON public.contacts;
CREATE TRIGGER queue_webhooks AFTER INSERT ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.webhooks_on_contact();

CREATE OR REPLACE FUNCTION public.webhooks_on_contact_tag()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c RECORD;
  v_tag TEXT;
BEGIN
  SELECT id, account_id, name, phone INTO c FROM public.contacts WHERE id = NEW.contact_id;
  IF c.id IS NULL THEN RETURN NEW; END IF;
  SELECT name INTO v_tag FROM public.tags WHERE id = NEW.tag_id;
  PERFORM public.queue_webhook_event(c.account_id, 'contact.tag_added', jsonb_build_object(
    'contact_id', c.id, 'name', c.name, 'phone', c.phone, 'tag_id', NEW.tag_id, 'tag', v_tag));
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.webhooks_on_contact_tag() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.webhooks_on_contact_tag() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_webhooks ON public.contact_tags;
CREATE TRIGGER queue_webhooks AFTER INSERT ON public.contact_tags
  FOR EACH ROW EXECUTE FUNCTION public.webhooks_on_contact_tag();

CREATE OR REPLACE FUNCTION public.webhooks_on_deal()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_data JSONB;
  v_stage TEXT;
  v_old_stage TEXT;
  v_pipeline TEXT;
  c RECORD;
BEGIN
  SELECT name INTO v_stage FROM public.pipeline_stages WHERE id = NEW.stage_id;
  SELECT name INTO v_pipeline FROM public.pipelines WHERE id = NEW.pipeline_id;
  SELECT name, phone INTO c FROM public.contacts WHERE id = NEW.contact_id;
  v_data := jsonb_build_object(
    'deal_id', NEW.id, 'title', NEW.title, 'value', NEW.value, 'currency', NEW.currency,
    'status', NEW.status, 'pipeline', v_pipeline, 'stage', v_stage,
    'contact_id', NEW.contact_id, 'contact_name', c.name, 'contact_phone', c.phone);
  IF TG_OP = 'INSERT' THEN
    PERFORM public.queue_webhook_event(NEW.account_id, 'deal.created', v_data);
  ELSIF OLD.stage_id IS DISTINCT FROM NEW.stage_id THEN
    SELECT name INTO v_old_stage FROM public.pipeline_stages WHERE id = OLD.stage_id;
    PERFORM public.queue_webhook_event(NEW.account_id, 'deal.stage_changed',
      v_data || jsonb_build_object('previous_stage', v_old_stage));
  END IF;
  IF NEW.status = 'won' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'won') THEN
    PERFORM public.queue_webhook_event(NEW.account_id, 'deal.won', v_data);
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.webhooks_on_deal() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.webhooks_on_deal() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_webhooks ON public.deals;
CREATE TRIGGER queue_webhooks AFTER INSERT OR UPDATE OF stage_id, status ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.webhooks_on_deal();

-- The cron takes a batch atomically (two overlapping ticks never send
-- the same event twice).
CREATE OR REPLACE FUNCTION public.claim_webhook_outbox(p_limit INT DEFAULT 500)
RETURNS SETOF public.webhook_outbox
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM public.webhook_outbox
  WHERE id IN (
    SELECT id FROM public.webhook_outbox ORDER BY id
    LIMIT LEAST(GREATEST(p_limit, 1), 1000)
    FOR UPDATE SKIP LOCKED
  )
  RETURNING *;
$$;
ALTER FUNCTION public.claim_webhook_outbox(INT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_webhook_outbox(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_webhook_outbox(INT) TO service_role;

-- Counter bump for an incoming webhook, in one statement.
CREATE OR REPLACE FUNCTION public.touch_inbound_webhook(p_id UUID, p_error TEXT)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.inbound_webhooks
  SET last_received_at = NOW(),
      received_count = received_count + CASE WHEN p_error IS NULL THEN 1 ELSE 0 END,
      last_error = p_error
  WHERE id = p_id;
$$;
ALTER FUNCTION public.touch_inbound_webhook(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.touch_inbound_webhook(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.touch_inbound_webhook(UUID, TEXT) TO service_role;

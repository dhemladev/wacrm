-- ============================================================
-- 910: Click-to-WhatsApp ads report + Meta Conversions API (fork-only)
--
--   plans.features            gains `ad_conversions`: off on Starter, on
--                             for every other plan (editable).
--   ads_report(from, to)      per-ad leads / replied / deals / won /
--                             revenue for the caller's account. SECURITY
--                             INVOKER, so RLS scopes every row read.
--   ad_conversion_settings    one row per account: on/off, the Meta
--                             dataset id, which events to send.
--                             Member-readable, server-written.
--   conversion_events         queue of events for Meta, filled by the
--                             triggers below (deals change straight from
--                             the browser) and sent by the 5-minute cron.
--                             Member-readable, server-written.
-- ============================================================

UPDATE public.plans
SET features = features || jsonb_build_object('ad_conversions', code <> 'starter')
WHERE NOT (features ? 'ad_conversions');

CREATE TABLE IF NOT EXISTS public.ad_conversion_settings (
  account_id          UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  enabled             BOOLEAN NOT NULL DEFAULT FALSE,
  dataset_id          TEXT,
  send_lead           BOOLEAN NOT NULL DEFAULT TRUE,
  qualified_stage_ids UUID[] NOT NULL DEFAULT '{}',
  send_purchase       BOOLEAN NOT NULL DEFAULT TRUE,
  send_store_orders   BOOLEAN NOT NULL DEFAULT FALSE,
  last_error          TEXT,
  last_sent_at        TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.conversion_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  contact_id      UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  deal_id         UUID REFERENCES public.deals(id) ON DELETE SET NULL,
  event_name      TEXT NOT NULL CHECK (event_name IN ('LeadSubmitted', 'QualifiedLead', 'Purchase')),
  event_id        TEXT NOT NULL CHECK (length(event_id) <= 200),
  ctwa_clid       TEXT NOT NULL CHECK (length(ctwa_clid) <= 512),
  value           NUMERIC(14, 2),
  currency        TEXT CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'skipped')),
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at         TIMESTAMPTZ
);

-- One event per thing: re-moving a deal into the stage never resends.
CREATE UNIQUE INDEX IF NOT EXISTS conversion_events_account_event
  ON public.conversion_events(account_id, event_id);
CREATE INDEX IF NOT EXISTS conversion_events_pending
  ON public.conversion_events(next_attempt_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS conversion_events_account_created
  ON public.conversion_events(account_id, created_at DESC);
-- The ads report groups contacts by ad.
CREATE INDEX IF NOT EXISTS contacts_account_referral_received
  ON public.contacts(account_id, referral_received_at) WHERE referral_source IS NOT NULL;

-- ── Access ──────────────────────────────────────────────────
ALTER TABLE public.ad_conversion_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversion_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ad_conversion_settings, public.conversion_events FROM anon, authenticated;
GRANT SELECT ON TABLE public.ad_conversion_settings, public.conversion_events TO authenticated;
GRANT ALL ON TABLE public.ad_conversion_settings, public.conversion_events TO service_role;

DROP POLICY IF EXISTS ad_conversion_settings_select ON public.ad_conversion_settings;
CREATE POLICY ad_conversion_settings_select ON public.ad_conversion_settings FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS conversion_events_select ON public.conversion_events;
CREATE POLICY conversion_events_select ON public.conversion_events FOR SELECT
  USING (is_account_member(account_id));

-- ── Plan check: turning it on needs the plan; turning off always works ──
CREATE OR REPLACE FUNCTION public.enforce_plan_ad_conversions()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.enabled AND (TG_OP = 'INSERT' OR NOT OLD.enabled)
     AND NOT public.account_has_feature(NEW.account_id, 'ad_conversions') THEN
    PERFORM public.raise_plan_error('Ad conversion tracking', NEW.account_id);
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.enforce_plan_ad_conversions() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_plan_ad_conversions() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS enforce_plan ON public.ad_conversion_settings;
CREATE TRIGGER enforce_plan BEFORE INSERT OR UPDATE ON public.ad_conversion_settings
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_ad_conversions();

-- ── Queueing ────────────────────────────────────────────────
-- Returns the settings row when the account sends conversions now.
CREATE OR REPLACE FUNCTION public.ad_conversion_settings_for(p_account UUID)
RETURNS public.ad_conversion_settings
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.* FROM public.ad_conversion_settings s
  WHERE s.account_id = p_account AND s.enabled
    AND public.account_has_feature(p_account, 'ad_conversions');
$$;
ALTER FUNCTION public.ad_conversion_settings_for(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.ad_conversion_settings_for(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.queue_conversion_event(
  p_account UUID, p_contact UUID, p_deal UUID, p_event TEXT, p_event_id TEXT,
  p_value NUMERIC, p_currency TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_clid TEXT;
BEGIN
  SELECT NULLIF(btrim(c.referral_source->>'ctwa_clid'), '') INTO v_clid
  FROM public.contacts c WHERE c.id = p_contact AND c.account_id = p_account;
  IF v_clid IS NULL THEN RETURN; END IF;
  INSERT INTO public.conversion_events (account_id, contact_id, deal_id, event_name, event_id, ctwa_clid, value, currency)
  VALUES (p_account, p_contact, p_deal, p_event, p_event_id, left(v_clid, 512), p_value,
          CASE WHEN upper(p_currency) ~ '^[A-Z]{3}$' THEN upper(p_currency) END)
  ON CONFLICT (account_id, event_id) DO NOTHING;
END;
$$;
ALTER FUNCTION public.queue_conversion_event(UUID, UUID, UUID, TEXT, TEXT, NUMERIC, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.queue_conversion_event(UUID, UUID, UUID, TEXT, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;

-- A contact arriving from an ad (its first referral with a click id).
CREATE OR REPLACE FUNCTION public.conversions_on_contact()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.ad_conversion_settings;
BEGIN
  IF COALESCE(NEW.referral_source->>'ctwa_clid', '') = '' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND COALESCE(OLD.referral_source->>'ctwa_clid', '') <> '' THEN RETURN NEW; END IF;
  s := public.ad_conversion_settings_for(NEW.account_id);
  IF s.account_id IS NULL OR NOT s.send_lead THEN RETURN NEW; END IF;
  PERFORM public.queue_conversion_event(NEW.account_id, NEW.id, NULL, 'LeadSubmitted', 'lead:' || NEW.id, NULL, NULL);
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.conversions_on_contact() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.conversions_on_contact() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_conversions ON public.contacts;
CREATE TRIGGER queue_conversions AFTER INSERT OR UPDATE OF referral_source ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.conversions_on_contact();

-- A deal reaching a chosen stage, or won.
CREATE OR REPLACE FUNCTION public.conversions_on_deal()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.ad_conversion_settings;
BEGIN
  IF NEW.contact_id IS NULL THEN RETURN NEW; END IF;
  s := public.ad_conversion_settings_for(NEW.account_id);
  IF s.account_id IS NULL THEN RETURN NEW; END IF;
  IF NEW.stage_id = ANY (s.qualified_stage_ids)
     AND (TG_OP = 'INSERT' OR OLD.stage_id IS DISTINCT FROM NEW.stage_id) THEN
    PERFORM public.queue_conversion_event(NEW.account_id, NEW.contact_id, NEW.id, 'QualifiedLead',
      'qualified:' || NEW.id, NULL, NULL);
  END IF;
  IF s.send_purchase AND NEW.status = 'won'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'won') THEN
    PERFORM public.queue_conversion_event(NEW.account_id, NEW.contact_id, NEW.id, 'Purchase',
      'purchase:' || NEW.id, NEW.value, COALESCE(NEW.currency, 'INR'));
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.conversions_on_deal() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.conversions_on_deal() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_conversions ON public.deals;
CREATE TRIGGER queue_conversions AFTER INSERT OR UPDATE OF stage_id, status ON public.deals
  FOR EACH ROW EXECUTE FUNCTION public.conversions_on_deal();

-- A store order (R3) placed by an ad contact.
CREATE OR REPLACE FUNCTION public.conversions_on_store_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  s public.ad_conversion_settings;
BEGIN
  IF NEW.contact_id IS NULL OR NEW.cancelled THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.contact_id IS NOT DISTINCT FROM NEW.contact_id THEN RETURN NEW; END IF;
  s := public.ad_conversion_settings_for(NEW.account_id);
  IF s.account_id IS NULL OR NOT s.send_store_orders THEN RETURN NEW; END IF;
  PERFORM public.queue_conversion_event(NEW.account_id, NEW.contact_id, NULL, 'Purchase',
    'order:' || NEW.id, NEW.total, NEW.currency);
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.conversions_on_store_order() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.conversions_on_store_order() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS queue_conversions ON public.store_orders;
CREATE TRIGGER queue_conversions AFTER INSERT OR UPDATE OF contact_id ON public.store_orders
  FOR EACH ROW EXECUTE FUNCTION public.conversions_on_store_order();

-- ── Ads report ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ads_report(p_from TIMESTAMPTZ, p_to TIMESTAMPTZ)
RETURNS TABLE (
  ad_id TEXT,
  headline TEXT,
  source_url TEXT,
  leads BIGINT,
  replied BIGINT,
  deals BIGINT,
  won BIGINT,
  revenue NUMERIC
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH ad_contacts AS (
    SELECT c.id,
           COALESCE(NULLIF(c.referral_source->>'source_id', ''), 'unknown') AS ad_id,
           c.referral_source->>'headline' AS headline,
           c.referral_source->>'source_url' AS source_url
    FROM public.contacts c
    WHERE c.referral_source IS NOT NULL
      AND COALESCE(c.referral_source->>'source_type', 'ad') = 'ad'
      AND c.referral_received_at >= p_from AND c.referral_received_at < p_to
  )
  SELECT a.ad_id,
         max(a.headline),
         max(a.source_url),
         count(DISTINCT a.id),
         count(DISTINCT a.id) FILTER (WHERE EXISTS (
           SELECT 1 FROM public.conversations cv
           JOIN public.messages m ON m.conversation_id = cv.id
           WHERE cv.contact_id = a.id AND m.sender_type IN ('agent', 'bot'))),
         count(DISTINCT d.id),
         count(DISTINCT d.id) FILTER (WHERE d.status = 'won'),
         COALESCE(sum(d.value) FILTER (WHERE d.status = 'won'), 0)
  FROM ad_contacts a
  LEFT JOIN public.deals d ON d.contact_id = a.id
  GROUP BY a.ad_id
  ORDER BY count(DISTINCT a.id) DESC
  LIMIT 200;
$$;
REVOKE ALL ON FUNCTION public.ads_report(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ads_report(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated;

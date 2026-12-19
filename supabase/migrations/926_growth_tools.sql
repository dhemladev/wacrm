-- ============================================================
-- 926: WhatsApp links, QR codes and the website chat widget (fork-only).
--
-- wa_links             a tracked wa.me link (kind 'link') or a website
--                      widget (kind 'widget'); code is used in
--                      /w/<code> and in the "(ref <code>)" tag added to
--                      the pre-filled message
-- wa_link_clicks       each human click (kept 180 days)
-- conversations.source_link_id / contacts.first_source_link_id
--                      which link or widget started the chat
-- wa_link_stats(from, to)   clicks, chats and new contacts per link (RLS)
-- plan features growth_tools (all plans), website_widget (off on Starter)
-- ============================================================

CREATE TABLE IF NOT EXISTS public.wa_links (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  kind                TEXT NOT NULL DEFAULT 'link' CHECK (kind IN ('link', 'widget')),
  name                TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  code                TEXT NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9]{6}$'),
  whatsapp_config_id  UUID REFERENCES public.whatsapp_config(id) ON DELETE SET NULL,
  prefill_text        TEXT CHECK (prefill_text IS NULL OR char_length(prefill_text) <= 500),
  utm_source          TEXT CHECK (utm_source IS NULL OR char_length(utm_source) <= 100),
  utm_medium          TEXT CHECK (utm_medium IS NULL OR char_length(utm_medium) <= 100),
  utm_campaign        TEXT CHECK (utm_campaign IS NULL OR char_length(utm_campaign) <= 100),
  tag_id              UUID REFERENCES public.tags(id) ON DELETE SET NULL,
  widget              JSONB NOT NULL DEFAULT '{}'::jsonb,
  enabled             BOOLEAN NOT NULL DEFAULT TRUE,
  clicks              INTEGER NOT NULL DEFAULT 0,
  created_by          UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS wa_links_account ON public.wa_links(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.wa_link_clicks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  link_id     UUID NOT NULL REFERENCES public.wa_links(id) ON DELETE CASCADE,
  referrer    TEXT,
  page_url    TEXT,
  device      TEXT CHECK (device IS NULL OR device IN ('mobile', 'desktop', 'tablet')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS wa_link_clicks_link ON public.wa_link_clicks(link_id, created_at DESC);

ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS source_link_id UUID REFERENCES public.wa_links(id) ON DELETE SET NULL;
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS first_source_link_id UUID REFERENCES public.wa_links(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS conversations_source_link ON public.conversations(source_link_id) WHERE source_link_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS contacts_first_source_link ON public.contacts(first_source_link_id) WHERE first_source_link_id IS NOT NULL;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['wa_links', 'wa_link_clicks'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (is_account_member(account_id, ''viewer''))', t || '_select', t);
  END LOOP;
END $$;

-- Count a click (service role, from /w/<code>).
CREATE OR REPLACE FUNCTION public.record_wa_link_click(p_link_id UUID, p_referrer TEXT, p_page TEXT, p_device TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
BEGIN
  UPDATE public.wa_links SET clicks = clicks + 1 WHERE id = p_link_id AND enabled RETURNING account_id INTO v_account;
  IF v_account IS NULL THEN
    RETURN;
  END IF;
  INSERT INTO public.wa_link_clicks (account_id, link_id, referrer, page_url, device)
  VALUES (v_account, p_link_id, left(p_referrer, 500), left(p_page, 500),
          CASE WHEN p_device IN ('mobile', 'desktop', 'tablet') THEN p_device END);
END;
$$;
ALTER FUNCTION public.record_wa_link_click(UUID, TEXT, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_wa_link_click(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_wa_link_click(UUID, TEXT, TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.prune_wa_link_clicks()
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM public.wa_link_clicks WHERE created_at < NOW() - INTERVAL '180 days';
$$;
ALTER FUNCTION public.prune_wa_link_clicks() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prune_wa_link_clicks() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_wa_link_clicks() TO service_role;

-- Per link: clicks, chats started and new contacts in a period (caller's rights, RLS applies).
CREATE OR REPLACE FUNCTION public.wa_link_stats(p_from TIMESTAMPTZ, p_to TIMESTAMPTZ)
RETURNS TABLE (link_id UUID, clicks BIGINT, chats BIGINT, contacts BIGINT)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT l.id,
         (SELECT COUNT(*) FROM public.wa_link_clicks k WHERE k.link_id = l.id AND k.created_at >= p_from AND k.created_at < p_to),
         (SELECT COUNT(*) FROM public.conversations c WHERE c.source_link_id = l.id AND c.created_at >= p_from AND c.created_at < p_to),
         (SELECT COUNT(*) FROM public.contacts p WHERE p.first_source_link_id = l.id AND p.created_at >= p_from AND p.created_at < p_to)
  FROM public.wa_links l;
$$;
REVOKE ALL ON FUNCTION public.wa_link_stats(TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wa_link_stats(TIMESTAMPTZ, TIMESTAMPTZ) TO authenticated, service_role;

DO $$
BEGIN
  DROP TRIGGER IF EXISTS audit_changes ON public.wa_links;
  CREATE TRIGGER audit_changes AFTER INSERT OR UPDATE OF name, prefill_text, enabled, whatsapp_config_id, tag_id, widget OR DELETE ON public.wa_links
    FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('wa_link');
END $$;

UPDATE public.plans
SET features = features || jsonb_build_object('growth_tools', TRUE)
WHERE NOT (features ? 'growth_tools');
UPDATE public.plans
SET features = features || jsonb_build_object('website_widget', code <> 'starter')
WHERE NOT (features ? 'website_widget');

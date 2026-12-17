-- ============================================================
-- 906: click tracking for template URL buttons (fork-only migration)
--
--   message_templates.link_destinations
--       {"<button index>": "https://real-destination"} for URL buttons
--       sent through a Telesure short link (https://<short>/{{1}}).
--       Kept apart from `buttons` so "Sync from Meta" (which rewrites
--       `buttons`) never loses the destinations.
--   tracked_links
--       one row per tracked button per sent message: a 7-character
--       code (the {{1}} suffix), the destination, the recipient phone
--       and, once sent, the WhatsApp message id. Clicks are counted
--       here; IP addresses are never stored.
--   broadcast_recipients.clicked_at / broadcasts.clicked_count
--       first click per recipient, found through the message id, so
--       every send path (wizard, API, scheduler) is attributed without
--       passing broadcast ids around.
--   record_link_click(code)
--       called by the /r/<code> redirect (service role): counts the
--       click and returns where to send the visitor.
-- ============================================================

ALTER TABLE public.message_templates
  ADD COLUMN IF NOT EXISTS link_destinations JSONB;

ALTER TABLE public.broadcast_recipients
  ADD COLUMN IF NOT EXISTS clicked_at TIMESTAMPTZ;

ALTER TABLE public.broadcasts
  ADD COLUMN IF NOT EXISTS clicked_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.tracked_links (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code              TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Za-z0-9]{7}$'),
  account_id        UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  template_name     TEXT,
  button_index      SMALLINT,
  destination       TEXT NOT NULL CHECK (destination ~* '^https?://'),
  phone             TEXT,
  whatsapp_message_id TEXT,
  contact_id        UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  broadcast_id      UUID REFERENCES public.broadcasts(id) ON DELETE SET NULL,
  recipient_id      UUID REFERENCES public.broadcast_recipients(id) ON DELETE SET NULL,
  clicks            INTEGER NOT NULL DEFAULT 0,
  first_clicked_at  TIMESTAMPTZ,
  last_clicked_at   TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tracked_links_account ON public.tracked_links(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tracked_links_wamid ON public.tracked_links(whatsapp_message_id)
  WHERE whatsapp_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tracked_links_contact ON public.tracked_links(contact_id)
  WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tracked_links_broadcast ON public.tracked_links(broadcast_id)
  WHERE broadcast_id IS NOT NULL;

ALTER TABLE public.tracked_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tracked_links FROM anon, authenticated;
GRANT SELECT ON TABLE public.tracked_links TO authenticated;
GRANT ALL ON TABLE public.tracked_links TO service_role;

DROP POLICY IF EXISTS tracked_links_select ON public.tracked_links;
CREATE POLICY tracked_links_select ON public.tracked_links FOR SELECT
  USING (is_account_member(account_id));

-- ------------------------------------------------------------
-- Count a click. p_count = false (link-preview bots) only looks the
-- code up. Returns NULL for an unknown code.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_link_click(p_code TEXT, p_count BOOLEAN DEFAULT TRUE)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_link      public.tracked_links;
  v_recipient public.broadcast_recipients;
  v_contact   UUID;
  v_first     BOOLEAN;
BEGIN
  SELECT * INTO v_link FROM public.tracked_links WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF NOT p_count THEN
    RETURN jsonb_build_object('destination', v_link.destination, 'counted', false);
  END IF;

  v_first := v_link.first_clicked_at IS NULL;
  v_contact := v_link.contact_id;

  -- First click: attribute it to the broadcast recipient that carried
  -- this message, and to the contact.
  IF v_first THEN
    IF v_link.whatsapp_message_id IS NOT NULL THEN
      SELECT * INTO v_recipient FROM public.broadcast_recipients
      WHERE whatsapp_message_id = v_link.whatsapp_message_id
      FOR UPDATE;
      IF FOUND THEN
        v_contact := COALESCE(v_contact, v_recipient.contact_id);
        IF v_recipient.clicked_at IS NULL THEN
          UPDATE public.broadcast_recipients SET clicked_at = NOW() WHERE id = v_recipient.id;
          UPDATE public.broadcasts SET clicked_count = clicked_count + 1
          WHERE id = v_recipient.broadcast_id;
        END IF;
      END IF;
    END IF;
    IF v_contact IS NULL AND v_link.phone IS NOT NULL THEN
      SELECT id INTO v_contact FROM public.contacts
      WHERE account_id = v_link.account_id
        AND phone_normalized = regexp_replace(v_link.phone, '\D', '', 'g')
      ORDER BY created_at
      LIMIT 1;
    END IF;
  END IF;

  UPDATE public.tracked_links
  SET clicks = clicks + 1,
      first_clicked_at = COALESCE(first_clicked_at, NOW()),
      last_clicked_at = NOW(),
      contact_id = COALESCE(contact_id, v_contact),
      broadcast_id = COALESCE(broadcast_id, v_recipient.broadcast_id),
      recipient_id = COALESCE(recipient_id, v_recipient.id)
  WHERE id = v_link.id;

  RETURN jsonb_build_object(
    'destination', v_link.destination,
    'counted', true,
    'first', v_first,
    'account_id', v_link.account_id,
    'contact_id', v_contact,
    'broadcast_id', v_recipient.broadcast_id);
END;
$$;

ALTER FUNCTION public.record_link_click(TEXT, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_link_click(TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_link_click(TEXT, BOOLEAN) TO service_role;

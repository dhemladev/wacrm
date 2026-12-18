-- ============================================================
-- 917: Multiple WhatsApp numbers per workspace (same WABA) (fork-only)
--
-- whatsapp_config      one row per number; one is_default ("main")
--                      number per workspace; every number in a
--                      workspace must belong to the same WABA, so
--                      templates, forms and the ads dataset stay shared.
-- plans.limits         max_numbers (Starter 1, Growth 2, Enterprise 5).
-- conversations        whatsapp_config_id: one chat thread per contact
--                      per number. Existing chats move to the current
--                      number.
-- broadcasts           whatsapp_config_id: the number a broadcast is
--                      sent from (empty = main number).
-- ============================================================

-- ── Numbers ─────────────────────────────────────────────────
ALTER TABLE public.whatsapp_config
  ADD COLUMN IF NOT EXISTS label TEXT CHECK (label IS NULL OR length(btrim(label)) BETWEEN 1 AND 40),
  ADD COLUMN IF NOT EXISTS display_phone TEXT CHECK (display_phone IS NULL OR length(display_phone) <= 32),
  ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE public.whatsapp_config DROP CONSTRAINT IF EXISTS whatsapp_config_account_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_config_one_default
  ON public.whatsapp_config(account_id) WHERE is_default;

-- Same WABA + plan limit.
CREATE OR REPLACE FUNCTION public.enforce_whatsapp_numbers()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit BIGINT;
  v_count BIGINT;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.whatsapp_config w
    WHERE w.account_id = NEW.account_id AND w.id <> NEW.id
      AND w.waba_id IS DISTINCT FROM NEW.waba_id
  ) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'All numbers in a workspace must belong to the same WhatsApp Business Account (WABA).',
      HINT = 'numbers_same_waba';
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_limit := COALESCE(public.account_limit(NEW.account_id, 'max_numbers'), NULL);
    IF v_limit IS NOT NULL THEN
      SELECT count(*) INTO v_count FROM public.whatsapp_config WHERE account_id = NEW.account_id;
      IF v_count + 1 > v_limit THEN
        RAISE EXCEPTION USING
          ERRCODE = 'P0001',
          MESSAGE = format('Your plan allows %s WhatsApp number(s). Ask Telesure to upgrade for more.', v_limit),
          HINT = 'plan_limit_numbers';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.enforce_whatsapp_numbers() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_whatsapp_numbers() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS enforce_whatsapp_numbers ON public.whatsapp_config;
CREATE TRIGGER enforce_whatsapp_numbers BEFORE INSERT OR UPDATE OF waba_id, account_id ON public.whatsapp_config
  FOR EACH ROW EXECUTE FUNCTION public.enforce_whatsapp_numbers();

-- Plan limits (Telesure admin can change them in Plans).
UPDATE public.plans SET limits = COALESCE(limits, '{}'::jsonb) || jsonb_build_object('max_numbers', 1)
  WHERE code = 'starter' AND NOT (COALESCE(limits, '{}'::jsonb) ? 'max_numbers');
UPDATE public.plans SET limits = COALESCE(limits, '{}'::jsonb) || jsonb_build_object('max_numbers', 2)
  WHERE code = 'growth' AND NOT (COALESCE(limits, '{}'::jsonb) ? 'max_numbers');
UPDATE public.plans SET limits = COALESCE(limits, '{}'::jsonb) || jsonb_build_object('max_numbers', 5)
  WHERE code = 'enterprise' AND NOT (COALESCE(limits, '{}'::jsonb) ? 'max_numbers');

-- ── Conversations per number ────────────────────────────────
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS whatsapp_config_id UUID REFERENCES public.whatsapp_config(id) ON DELETE SET NULL;

UPDATE public.conversations c
SET whatsapp_config_id = w.id
FROM public.whatsapp_config w
WHERE w.account_id = c.account_id AND w.is_default AND c.whatsapp_config_id IS NULL;

DROP INDEX IF EXISTS public.idx_conversations_account_contact;
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_account_contact_number
  ON public.conversations(account_id, contact_id, whatsapp_config_id) NULLS NOT DISTINCT;
CREATE INDEX IF NOT EXISTS idx_conversations_number ON public.conversations(whatsapp_config_id);

-- Removing a number keeps its chats (as history) without breaking the
-- one-thread rule: a chat whose contact already has a history thread
-- is folded into it.
CREATE OR REPLACE FUNCTION public.detach_number_conversations()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r RECORD;
  v_keep UUID;
BEGIN
  FOR r IN SELECT id, contact_id FROM public.conversations WHERE whatsapp_config_id = OLD.id LOOP
    SELECT id INTO v_keep FROM public.conversations
    WHERE account_id = OLD.account_id AND contact_id = r.contact_id AND whatsapp_config_id IS NULL;
    IF v_keep IS NULL THEN
      UPDATE public.conversations SET whatsapp_config_id = NULL WHERE id = r.id;
    ELSE
      UPDATE public.messages SET conversation_id = v_keep WHERE conversation_id = r.id;
      DELETE FROM public.conversations WHERE id = r.id;
    END IF;
  END LOOP;
  RETURN OLD;
END;
$$;
ALTER FUNCTION public.detach_number_conversations() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.detach_number_conversations() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS detach_number_conversations ON public.whatsapp_config;
CREATE TRIGGER detach_number_conversations BEFORE DELETE ON public.whatsapp_config
  FOR EACH ROW EXECUTE FUNCTION public.detach_number_conversations();

-- Reconnecting the main number picks its old chats back up.
CREATE OR REPLACE FUNCTION public.adopt_number_conversations()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.is_default THEN
    UPDATE public.conversations c
    SET whatsapp_config_id = NEW.id
    WHERE c.account_id = NEW.account_id
      AND c.whatsapp_config_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.conversations o
        WHERE o.account_id = c.account_id AND o.contact_id = c.contact_id AND o.whatsapp_config_id = NEW.id
      );
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION public.adopt_number_conversations() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.adopt_number_conversations() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS adopt_number_conversations ON public.whatsapp_config;
CREATE TRIGGER adopt_number_conversations AFTER INSERT ON public.whatsapp_config
  FOR EACH ROW EXECUTE FUNCTION public.adopt_number_conversations();

-- ── Broadcasts ──────────────────────────────────────────────
ALTER TABLE public.broadcasts
  ADD COLUMN IF NOT EXISTS whatsapp_config_id UUID REFERENCES public.whatsapp_config(id) ON DELETE SET NULL;

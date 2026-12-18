-- ============================================================
-- 918: Move a workspace to a new WhatsApp Business Account (fork-only)
--
-- Used for Meta's INR-billing switch (a new INR WABA) or any WABA
-- change. Every number row is changed IN PLACE, so contacts, chats and
-- their messages stay attached. Templates are copied to the new WABA
-- by the app first; this function then switches everything in one
-- transaction.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.whatsapp_moves (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  old_waba_id  TEXT,
  new_waba_id  TEXT NOT NULL,
  moved_by     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  numbers      JSONB NOT NULL DEFAULT '[]'::jsonb,
  templates    JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS whatsapp_moves_account ON public.whatsapp_moves(account_id, created_at DESC);

ALTER TABLE public.whatsapp_moves ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.whatsapp_moves FROM anon, authenticated;
GRANT SELECT ON TABLE public.whatsapp_moves TO authenticated;
GRANT ALL ON TABLE public.whatsapp_moves TO service_role;
DROP POLICY IF EXISTS whatsapp_moves_select ON public.whatsapp_moves;
CREATE POLICY whatsapp_moves_select ON public.whatsapp_moves FOR SELECT USING (is_account_member(account_id, 'admin'));

-- The same-WABA rule (917) is checked once at the end of a move instead
-- of after each row.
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
  IF COALESCE(current_setting('telesure.moving_waba', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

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
    v_limit := public.account_limit(NEW.account_id, 'max_numbers');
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

-- p_numbers:   [{ "config_id", "phone_number_id" (null = remove), "display_phone",
--                 "registered_at", "registration_error" }]  — one entry per current number
-- p_templates: [{ "id", "meta_template_id", "status", "error" }]  — copy results
-- p_token:     the new access token, already encrypted by the app
CREATE OR REPLACE FUNCTION public.move_whatsapp_account(
  p_account UUID,
  p_actor UUID,
  p_new_waba TEXT,
  p_token TEXT,
  p_numbers JSONB,
  p_templates JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old_waba TEXT;
  v_main UUID;
  v_n JSONB;
  v_t JSONB;
  v_move UUID;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF p_new_waba IS NULL OR p_new_waba !~ '^[0-9]{5,30}$' THEN
    RAISE EXCEPTION 'Invalid WABA ID' USING ERRCODE = '22023';
  END IF;
  SELECT id, waba_id INTO v_main, v_old_waba FROM public.whatsapp_config WHERE account_id = p_account AND is_default;
  IF v_main IS NULL THEN
    RAISE EXCEPTION 'This workspace has no WhatsApp number to move' USING ERRCODE = 'P0002';
  END IF;
  -- Every current number must be in the mapping, and the main one must move.
  IF EXISTS (
    SELECT 1 FROM public.whatsapp_config w
    WHERE w.account_id = p_account
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_numbers) e WHERE (e->>'config_id')::uuid = w.id)
  ) THEN
    RAISE EXCEPTION 'Every number needs a new number or "remove"' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_numbers) e
    WHERE (e->>'config_id')::uuid = v_main AND NULLIF(e->>'phone_number_id', '') IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'The main number must move to a number in the new WABA' USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('telesure.moving_waba', 'on', true);

  -- Removed numbers: their chats become history (917 trigger).
  DELETE FROM public.whatsapp_config w
  USING jsonb_array_elements(p_numbers) e
  WHERE w.account_id = p_account AND w.id = (e->>'config_id')::uuid AND NULLIF(e->>'phone_number_id', '') IS NULL;

  -- Free the old ids first so numbers can swap without tripping the unique key.
  UPDATE public.whatsapp_config SET phone_number_id = 'moving-' || id::text WHERE account_id = p_account;

  FOR v_n IN SELECT * FROM jsonb_array_elements(p_numbers) LOOP
    CONTINUE WHEN NULLIF(v_n->>'phone_number_id', '') IS NULL;
    UPDATE public.whatsapp_config SET
      phone_number_id = v_n->>'phone_number_id',
      waba_id = p_new_waba,
      access_token = p_token,
      display_phone = left(NULLIF(v_n->>'display_phone', ''), 32),
      status = CASE WHEN NULLIF(v_n->>'registration_error', '') IS NULL THEN 'connected' ELSE 'disconnected' END,
      connected_at = CASE WHEN NULLIF(v_n->>'registration_error', '') IS NULL THEN v_now END,
      registered_at = NULLIF(v_n->>'registered_at', '')::timestamptz,
      last_registration_error = NULLIF(v_n->>'registration_error', ''),
      subscribed_apps_at = v_now,
      mm_api_status = NULL,
      mm_api_checked_at = NULL,
      updated_at = v_now
    WHERE id = (v_n->>'config_id')::uuid AND account_id = p_account;
  END LOOP;

  IF EXISTS (SELECT 1 FROM public.whatsapp_config WHERE account_id = p_account AND phone_number_id LIKE 'moving-%') THEN
    RAISE EXCEPTION 'A number was not mapped' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(DISTINCT waba_id) FROM public.whatsapp_config WHERE account_id = p_account) <> 1 THEN
    RAISE EXCEPTION 'All numbers must end up in the new WABA' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('telesure.moving_waba', 'off', true);

  -- Templates: new Meta ids / statuses from the copy step.
  FOR v_t IN SELECT * FROM jsonb_array_elements(COALESCE(p_templates, '[]'::jsonb)) LOOP
    UPDATE public.message_templates SET
      meta_template_id = NULLIF(v_t->>'meta_template_id', ''),
      status = COALESCE(NULLIF(v_t->>'status', ''), status),
      submission_error = NULLIF(v_t->>'error', ''),
      rejection_reason = NULL,
      last_submitted_at = v_now,
      updated_at = v_now
    WHERE id = (v_t->>'id')::uuid AND account_id = p_account;
  END LOOP;

  -- Per-WABA things that must be redone.
  UPDATE public.whatsapp_forms SET
    status = 'draft', meta_flow_id = NULL,
    last_error = 'Publish again: the form must be recreated in the new WhatsApp Business Account.',
    updated_at = v_now
  WHERE account_id = p_account AND meta_flow_id IS NOT NULL;
  UPDATE public.ad_conversion_settings SET
    enabled = FALSE,
    last_error = 'Reconnect your dataset: the workspace moved to a new WhatsApp Business Account.',
    updated_at = v_now
  WHERE account_id = p_account AND enabled;

  INSERT INTO public.whatsapp_moves (account_id, old_waba_id, new_waba_id, moved_by, numbers, templates)
  VALUES (p_account, v_old_waba, p_new_waba, p_actor, p_numbers, COALESCE(p_templates, '[]'::jsonb))
  RETURNING id INTO v_move;

  PERFORM public.write_audit(p_account, p_actor, 'whatsapp.moved', 'whatsapp_account', p_new_waba,
    format('Moved from WABA %s to %s', COALESCE(v_old_waba, '?'), p_new_waba),
    jsonb_build_object('numbers', jsonb_array_length(p_numbers), 'templates', jsonb_array_length(COALESCE(p_templates, '[]'::jsonb))),
    NULL);
  RETURN v_move;
END;
$$;
ALTER FUNCTION public.move_whatsapp_account(UUID, UUID, TEXT, TEXT, JSONB, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.move_whatsapp_account(UUID, UUID, TEXT, TEXT, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.move_whatsapp_account(UUID, UUID, TEXT, TEXT, JSONB, JSONB) TO service_role;

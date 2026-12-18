-- ============================================================
-- 909: WhatsApp Forms (Meta WhatsApp Flows), fork-only
--
--   plans.features   gains `whatsapp_forms`: off on Starter, on for
--                    every other plan (editable in /admin/plans).
--   whatsapp_forms   a form built in WACRM and published to Meta as an
--                    endpoint-less WhatsApp Flow. Members can read;
--                    only the server writes, after checking owner/admin.
--   form_responses   one row per submitted form (from the webhook's
--                    nfm_reply). Server-written, member-readable.
-- ============================================================

UPDATE public.plans
SET features = features || jsonb_build_object('whatsapp_forms', code <> 'starter')
WHERE NOT (features ? 'whatsapp_forms');

CREATE TABLE IF NOT EXISTS public.whatsapp_forms (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name              TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  category          TEXT NOT NULL DEFAULT 'LEAD_GENERATION' CHECK (category IN (
                      'SIGN_UP', 'SIGN_IN', 'APPOINTMENT_BOOKING', 'LEAD_GENERATION',
                      'CONTACT_US', 'CUSTOMER_SUPPORT', 'SURVEY', 'OTHER')),
  title             TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 30),
  intro             TEXT NOT NULL DEFAULT '' CHECK (length(intro) <= 1000),
  submit_label      TEXT NOT NULL DEFAULT 'Submit' CHECK (length(submit_label) BETWEEN 1 AND 35),
  fields            JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(fields) = 'array'),
  meta_flow_id      TEXT,
  status            TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'deprecated')),
  validation_errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_error        TEXT,
  published_at      TIMESTAMPTZ,
  created_by        UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_forms_account_name
  ON public.whatsapp_forms(account_id, lower(name));

CREATE TABLE IF NOT EXISTS public.form_responses (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  form_id         UUID NOT NULL REFERENCES public.whatsapp_forms(id) ON DELETE CASCADE,
  contact_id      UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  message_id      TEXT NOT NULL,
  answers         JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(answers) = 'object'),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Meta retries webhooks; the WhatsApp message id makes a replay a no-op.
CREATE UNIQUE INDEX IF NOT EXISTS form_responses_message
  ON public.form_responses(form_id, message_id);
CREATE INDEX IF NOT EXISTS form_responses_form_created
  ON public.form_responses(form_id, created_at DESC);
CREATE INDEX IF NOT EXISTS form_responses_contact
  ON public.form_responses(contact_id);

-- ── Access ──────────────────────────────────────────────────
ALTER TABLE public.whatsapp_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.form_responses ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.whatsapp_forms, public.form_responses FROM anon, authenticated;
GRANT SELECT ON TABLE public.whatsapp_forms, public.form_responses TO authenticated;
GRANT ALL ON TABLE public.whatsapp_forms, public.form_responses TO service_role;

DROP POLICY IF EXISTS whatsapp_forms_select ON public.whatsapp_forms;
CREATE POLICY whatsapp_forms_select ON public.whatsapp_forms FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS form_responses_select ON public.form_responses;
CREATE POLICY form_responses_select ON public.form_responses FOR SELECT
  USING (is_account_member(account_id));

-- ── Plan check ──────────────────────────────────────────────
-- Creating a form or publishing it needs the plan. Saving Meta's
-- status, deprecating and deleting always work, even after a downgrade.
CREATE OR REPLACE FUNCTION public.enforce_plan_whatsapp_forms()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR (NEW.status = 'published' AND OLD.status IS DISTINCT FROM 'published'))
     AND NOT public.account_has_feature(NEW.account_id, 'whatsapp_forms') THEN
    PERFORM public.raise_plan_error('WhatsApp Forms', NEW.account_id);
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.enforce_plan_whatsapp_forms() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_plan_whatsapp_forms() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_plan ON public.whatsapp_forms;
CREATE TRIGGER enforce_plan BEFORE INSERT OR UPDATE ON public.whatsapp_forms
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_whatsapp_forms();

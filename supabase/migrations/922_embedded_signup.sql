-- ============================================================
-- 922: Self-serve WhatsApp connect (Meta Embedded Signup), fork-only.
-- Built switched off: the app shows it only when the Meta app ID, the
-- Embedded Signup configuration ID and EMBEDDED_SIGNUP_ENABLED are set.
--
-- embedded_signup_attempts   each try and where it stopped (Telesure can help)
-- whatsapp_config.two_step_pin   the PIN we set when registering (encrypted)
-- plans.features.embedded_signup on for every plan (Telesure can turn it
--                                off per client with feature overrides)
-- ============================================================

CREATE TABLE IF NOT EXISTS public.embedded_signup_attempts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  user_id          UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  status           TEXT NOT NULL CHECK (status IN ('cancelled', 'error', 'completed')),
  step             TEXT,
  waba_id          TEXT,
  phone_number_id  TEXT,
  error            TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS embedded_signup_attempts_account ON public.embedded_signup_attempts(account_id, created_at DESC);
ALTER TABLE public.embedded_signup_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.embedded_signup_attempts FROM anon, authenticated;
GRANT SELECT ON TABLE public.embedded_signup_attempts TO authenticated;
GRANT ALL ON TABLE public.embedded_signup_attempts TO service_role;
DROP POLICY IF EXISTS embedded_signup_attempts_select ON public.embedded_signup_attempts;
CREATE POLICY embedded_signup_attempts_select ON public.embedded_signup_attempts
  FOR SELECT USING (is_account_member(account_id, 'admin'));

-- Encrypted by the app (AES-256-GCM), like access_token; the app never sends it to the browser.
ALTER TABLE public.whatsapp_config ADD COLUMN IF NOT EXISTS two_step_pin TEXT;

UPDATE public.plans
SET features = features || jsonb_build_object('embedded_signup', TRUE)
WHERE NOT (features ? 'embedded_signup');

-- ============================================================
-- 924: Free trials and onboarding (fork-only).
--
-- platform_settings.trial_*        Telesure's trial switch, plan, days,
--                                  billing mode and template cap
-- create_pending_subscription()    new accounts start a trial when on
-- account_subscriptions.trial_reminders   which reminders were sent
-- accounts.onboarding_dismissed_at        hide the getting-started card
-- notifications type 'trial_ending'
-- account_trial_state(account)     template cap usage (service role)
-- my_plan_options()                free plans are not offered for payment
-- ============================================================

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS trial_enabled      BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS trial_plan_code    TEXT REFERENCES public.plans(code) ON UPDATE CASCADE ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS trial_days         INTEGER NOT NULL DEFAULT 14 CHECK (trial_days BETWEEN 1 AND 90),
  ADD COLUMN IF NOT EXISTS trial_billing_mode TEXT NOT NULL DEFAULT 'byo_meta' CHECK (trial_billing_mode IN ('byo_meta', 'wallet')),
  ADD COLUMN IF NOT EXISTS trial_template_cap INTEGER CHECK (trial_template_cap IS NULL OR trial_template_cap > 0);

ALTER TABLE public.account_subscriptions
  ADD COLUMN IF NOT EXISTS trial_reminders TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS onboarding_dismissed_at TIMESTAMPTZ;

-- New accounts: a trial when Telesure has trials on, else pending as before.
CREATE OR REPLACE FUNCTION public.create_pending_subscription()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cfg public.platform_settings;
BEGIN
  SELECT * INTO v_cfg FROM public.platform_settings WHERE id = 1;
  IF v_cfg.trial_enabled AND v_cfg.trial_plan_code IS NOT NULL THEN
    INSERT INTO public.account_subscriptions (account_id, plan_code, status, billing_mode, period_start, period_end)
    VALUES (NEW.id, v_cfg.trial_plan_code, 'trialing', v_cfg.trial_billing_mode, NOW(), NOW() + make_interval(days => v_cfg.trial_days))
    ON CONFLICT (account_id) DO NOTHING;
  ELSE
    INSERT INTO public.account_subscriptions (account_id, status)
    VALUES (NEW.id, 'pending')
    ON CONFLICT (account_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.create_pending_subscription() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_pending_subscription() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (type IN ('conversation_assigned', 'sla_breach', 'weekly_report', 'trial_ending'));

-- Template messages sent during the current trial, against the cap.
CREATE OR REPLACE FUNCTION public.account_trial_state(p_account_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub public.account_subscriptions;
  v_cap INTEGER;
  v_used INTEGER := 0;
BEGIN
  SELECT * INTO v_sub FROM public.account_subscriptions WHERE account_id = p_account_id;
  IF NOT FOUND OR v_sub.status <> 'trialing' THEN
    RETURN jsonb_build_object('trialing', false);
  END IF;
  SELECT trial_template_cap INTO v_cap FROM public.platform_settings WHERE id = 1;
  IF v_cap IS NOT NULL THEN
    SELECT COUNT(*) INTO v_used
    FROM public.messages m
    JOIN public.conversations c ON c.id = m.conversation_id
    WHERE c.account_id = p_account_id
      AND m.template_name IS NOT NULL
      AND m.sender_type <> 'customer'
      AND m.created_at >= COALESCE(v_sub.trial_started_at, v_sub.period_start, v_sub.created_at);
  END IF;
  RETURN jsonb_build_object('trialing', true, 'cap', v_cap, 'used', v_used, 'ends_at', v_sub.period_end);
END;
$$;
ALTER FUNCTION public.account_trial_state(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.account_trial_state(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_trial_state(UUID) TO service_role;

-- Plans a client can pay for: free plans (e.g. a Trial plan) can't be bought.
CREATE OR REPLACE FUNCTION public.my_plan_options()
RETURNS TABLE (code TEXT, name TEXT, description TEXT, price_monthly_paise BIGINT, price_yearly_paise BIGINT, is_current BOOLEAN)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.code, p.name, p.description, p.price_monthly_paise, p.price_yearly_paise,
         p.code = s.plan_code AS is_current
  FROM public.plans p
  LEFT JOIN public.profiles pr ON pr.user_id = auth.uid()
  LEFT JOIN public.account_subscriptions s ON s.account_id = pr.account_id
  WHERE (p.is_active OR p.code = s.plan_code)
    AND (p.price_monthly_paise > 0 OR p.price_yearly_paise > 0)
  ORDER BY p.sort_order, p.code;
$$;
ALTER FUNCTION public.my_plan_options() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.my_plan_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_plan_options() TO authenticated;

-- ============================================================
-- 903: Payments (Razorpay + offline) and plan renewals
--
--   payment_orders  one row per payment attempt: a Razorpay order the
--                   client pays in Checkout, or an offline payment
--                   Telesure records. Amounts in integer paise:
--                   base (ex-GST) + gst = total charged.
--
--   purpose wallet_topup  → credits the wallet with the base amount
--   purpose plan_renewal  → extends the subscription by one cycle
--
-- fulfil_payment_order() is the only place a paid order takes effect;
-- it locks the row so the browser's verify call and Razorpay's webhook
-- racing each other apply it exactly once.
--
-- Also redefines account_access() with a 3-day grace period: an active
-- plan past its end date reads 'past_due' (still usable) for 3 days,
-- then 'expired'. Trials get no grace.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.payment_orders (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  purpose              TEXT NOT NULL CHECK (purpose IN ('wallet_topup', 'plan_renewal')),
  provider             TEXT NOT NULL CHECK (provider IN ('razorpay', 'offline')),
  status               TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed')),
  base_paise           BIGINT NOT NULL CHECK (base_paise > 0),
  gst_paise            BIGINT NOT NULL DEFAULT 0 CHECK (gst_paise >= 0),
  total_paise          BIGINT NOT NULL CHECK (total_paise > 0),
  plan_code            TEXT REFERENCES public.plans(code) ON UPDATE CASCADE ON DELETE SET NULL,
  billing_cycle        TEXT CHECK (billing_cycle IN ('monthly', 'yearly')),
  razorpay_order_id    TEXT UNIQUE,
  razorpay_payment_id  TEXT UNIQUE,
  reference            TEXT,
  period_start         TIMESTAMPTZ,
  period_end           TIMESTAMPTZ,
  created_by           UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  paid_at              TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (purpose <> 'plan_renewal' OR (plan_code IS NOT NULL AND billing_cycle IS NOT NULL)),
  CHECK (total_paise = base_paise + gst_paise)
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_account ON public.payment_orders(account_id, created_at DESC);

ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.payment_orders FROM anon, authenticated;
GRANT SELECT ON TABLE public.payment_orders TO authenticated;
GRANT ALL ON TABLE public.payment_orders TO service_role;

DROP POLICY IF EXISTS payment_orders_select ON public.payment_orders;
CREATE POLICY payment_orders_select ON public.payment_orders FOR SELECT
  USING (is_account_member(account_id));

-- ------------------------------------------------------------
-- Grace period in the effective status.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_access(p_account_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'account_id', p_account_id,
    'status', CASE
      WHEN s.account_id IS NULL THEN 'pending'
      WHEN s.status = 'active' AND s.period_end IS NOT NULL AND s.period_end < NOW()
           AND s.period_end + INTERVAL '3 days' > NOW() THEN 'past_due'
      WHEN s.status IN ('active', 'trialing', 'past_due')
           AND s.period_end IS NOT NULL AND s.period_end + INTERVAL '3 days' <= NOW() THEN 'expired'
      WHEN s.status = 'trialing' AND s.period_end IS NOT NULL AND s.period_end < NOW() THEN 'expired'
      ELSE s.status
    END,
    'stored_status', s.status,
    'plan_code', s.plan_code,
    'plan_name', p.name,
    'billing_mode', COALESCE(s.billing_mode, 'byo_meta'),
    'billing_cycle', COALESCE(s.billing_cycle, 'monthly'),
    'period_end', s.period_end,
    'grace_until', CASE WHEN s.period_end IS NOT NULL THEN s.period_end + INTERVAL '3 days' END,
    'features', COALESCE(p.features, '{}'::jsonb) || COALESCE(s.feature_overrides, '{}'::jsonb),
    'limits', COALESCE(p.limits, '{}'::jsonb) || COALESCE(s.limit_overrides, '{}'::jsonb)
  )
  FROM (SELECT p_account_id AS id) a
  LEFT JOIN public.account_subscriptions s ON s.account_id = a.id
  LEFT JOIN public.plans p ON p.code = s.plan_code;
$$;

-- ------------------------------------------------------------
-- Extend a subscription by one cycle. Continuous when renewed before
-- or during the grace period (the new period starts at the old end);
-- starts from now when renewed after the account had lapsed.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.extend_subscription(
  p_account_id UUID,
  p_plan_code  TEXT,
  p_cycle      TEXT
)
RETURNS public.account_subscriptions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub public.account_subscriptions;
  v_start TIMESTAMPTZ;
  v_end TIMESTAMPTZ;
BEGIN
  IF p_cycle NOT IN ('monthly', 'yearly') THEN
    RAISE EXCEPTION 'extend_subscription: bad cycle %', p_cycle;
  END IF;

  INSERT INTO public.account_subscriptions (account_id) VALUES (p_account_id)
  ON CONFLICT (account_id) DO NOTHING;
  SELECT * INTO v_sub FROM public.account_subscriptions WHERE account_id = p_account_id FOR UPDATE;

  IF v_sub.period_end IS NOT NULL
     AND v_sub.status IN ('active', 'past_due', 'trialing')
     AND v_sub.period_end + INTERVAL '3 days' > NOW() THEN
    v_start := GREATEST(v_sub.period_end, CASE WHEN v_sub.status = 'trialing' THEN NOW() ELSE v_sub.period_end END);
  ELSE
    v_start := NOW();
  END IF;
  v_end := v_start + CASE WHEN p_cycle = 'yearly' THEN INTERVAL '1 year' ELSE INTERVAL '1 month' END;

  UPDATE public.account_subscriptions
  SET plan_code = p_plan_code,
      billing_cycle = p_cycle,
      status = 'active',
      period_start = v_start,
      period_end = v_end,
      activated_at = COALESCE(activated_at, NOW())
  WHERE account_id = p_account_id
  RETURNING * INTO v_sub;
  RETURN v_sub;
END;
$$;

ALTER FUNCTION public.extend_subscription(UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.extend_subscription(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.extend_subscription(UUID, TEXT, TEXT) TO service_role;

-- ------------------------------------------------------------
-- Apply a paid Razorpay order exactly once.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fulfil_payment_order(
  p_razorpay_order_id   TEXT,
  p_razorpay_payment_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.payment_orders;
  v_sub public.account_subscriptions;
BEGIN
  SELECT * INTO v_order FROM public.payment_orders
  WHERE razorpay_order_id = p_razorpay_order_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'unknown_order');
  END IF;
  IF v_order.status = 'paid' THEN
    RETURN jsonb_build_object('ok', true, 'already', true, 'purpose', v_order.purpose, 'account_id', v_order.account_id);
  END IF;

  IF v_order.purpose = 'wallet_topup' THEN
    PERFORM public.wallet_apply(
      v_order.account_id, 'topup', v_order.base_paise,
      'Online recharge (Razorpay)', 'razorpay:' || p_razorpay_payment_id, v_order.created_by);
  ELSE
    v_sub := public.extend_subscription(v_order.account_id, v_order.plan_code, v_order.billing_cycle);
  END IF;

  UPDATE public.payment_orders
  SET status = 'paid',
      razorpay_payment_id = p_razorpay_payment_id,
      paid_at = NOW(),
      period_start = v_sub.period_start,
      period_end = v_sub.period_end
  WHERE id = v_order.id;

  RETURN jsonb_build_object('ok', true, 'already', false, 'purpose', v_order.purpose, 'account_id', v_order.account_id);
END;
$$;

ALTER FUNCTION public.fulfil_payment_order(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.fulfil_payment_order(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fulfil_payment_order(TEXT, TEXT) TO service_role;

-- ------------------------------------------------------------
-- Offline renewal recorded by Telesure staff (bank transfer, cheque).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_offline_renewal(
  p_account_id  UUID,
  p_plan_code   TEXT,
  p_cycle       TEXT,
  p_base_paise  BIGINT,
  p_gst_paise   BIGINT,
  p_reference   TEXT,
  p_actor       UUID
)
RETURNS public.payment_orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub public.account_subscriptions;
  v_order public.payment_orders;
BEGIN
  v_sub := public.extend_subscription(p_account_id, p_plan_code, p_cycle);
  INSERT INTO public.payment_orders
    (account_id, purpose, provider, status, base_paise, gst_paise, total_paise,
     plan_code, billing_cycle, reference, period_start, period_end, created_by, paid_at)
  VALUES
    (p_account_id, 'plan_renewal', 'offline', 'paid', p_base_paise, p_gst_paise, p_base_paise + p_gst_paise,
     p_plan_code, p_cycle, p_reference, v_sub.period_start, v_sub.period_end, p_actor, NOW())
  RETURNING * INTO v_order;
  RETURN v_order;
END;
$$;

ALTER FUNCTION public.record_offline_renewal(UUID, TEXT, TEXT, BIGINT, BIGINT, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_offline_renewal(UUID, TEXT, TEXT, BIGINT, BIGINT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_offline_renewal(UUID, TEXT, TEXT, BIGINT, BIGINT, TEXT, UUID) TO service_role;

-- Plan catalogue for the signed-in client's Billing page (active plans
-- plus their own, without rate cards).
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
  WHERE p.is_active OR p.code = s.plan_code
  ORDER BY p.sort_order, p.code;
$$;

ALTER FUNCTION public.my_plan_options() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.my_plan_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_plan_options() TO authenticated;

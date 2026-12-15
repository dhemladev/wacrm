-- ============================================================
-- 904: GST tax invoices (fork-only migration)
--
--   platform_settings         Telesure's own details (seller): legal
--                             name, GSTIN, address, state, invoice
--                             prefix, SAC code. One row (id = 1),
--                             edited in /admin/settings.
--   account_billing_profiles  each client's billing details (buyer):
--                             legal name, optional GSTIN, address,
--                             state. Edited by the client's owner/admin.
--   invoices                  one per paid payment_order, numbered
--                             <prefix>/<FY>/<0001> without gaps per
--                             financial year (April–March). Seller,
--                             buyer and lines are snapshotted so later
--                             edits never change an issued invoice.
--
-- GST is already 18% on every payment_order (migration 903). The
-- invoice splits it: CGST 9% + SGST 9% when the buyer's state equals
-- Telesure's, otherwise IGST 18%. A buyer with no state is treated as
-- being in Telesure's state.
--
-- Invoices are issued inside fulfil_payment_order / record_offline_
-- renewal (redefined below). If Telesure's GSTIN isn't set yet, no
-- invoice is issued; issue_missing_invoices() backfills later.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.platform_settings (
  id             INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  legal_name     TEXT,
  trade_name     TEXT,
  gstin          TEXT,
  pan            TEXT,
  address        TEXT,
  state_code     TEXT,
  email          TEXT,
  phone          TEXT,
  invoice_prefix TEXT NOT NULL DEFAULT 'TEL',
  sac_code       TEXT NOT NULL DEFAULT '998314',
  invoice_notes  TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO public.platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_settings FROM anon, authenticated;
GRANT ALL ON TABLE public.platform_settings TO service_role;

CREATE TABLE IF NOT EXISTS public.account_billing_profiles (
  account_id   UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  legal_name   TEXT,
  gstin        TEXT CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  address      TEXT,
  state_code   TEXT CHECK (state_code IS NULL OR state_code ~ '^[0-9]{2}$'),
  email        TEXT,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.account_billing_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_billing_profiles FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.account_billing_profiles TO authenticated;
GRANT ALL ON TABLE public.account_billing_profiles TO service_role;

DROP POLICY IF EXISTS account_billing_profiles_select ON public.account_billing_profiles;
CREATE POLICY account_billing_profiles_select ON public.account_billing_profiles FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS account_billing_profiles_insert ON public.account_billing_profiles;
CREATE POLICY account_billing_profiles_insert ON public.account_billing_profiles FOR INSERT
  WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS account_billing_profiles_update ON public.account_billing_profiles;
CREATE POLICY account_billing_profiles_update ON public.account_billing_profiles FOR UPDATE
  USING (is_account_member(account_id, 'admin'))
  WITH CHECK (is_account_member(account_id, 'admin'));

CREATE TABLE IF NOT EXISTS public.invoice_sequences (
  financial_year TEXT PRIMARY KEY,
  last_number    INTEGER NOT NULL DEFAULT 0
);
ALTER TABLE public.invoice_sequences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.invoice_sequences FROM anon, authenticated;
GRANT ALL ON TABLE public.invoice_sequences TO service_role;

CREATE TABLE IF NOT EXISTS public.invoices (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  payment_order_id   UUID NOT NULL UNIQUE REFERENCES public.payment_orders(id),
  number             TEXT NOT NULL UNIQUE,
  financial_year     TEXT NOT NULL,
  issued_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  seller             JSONB NOT NULL,
  buyer              JSONB NOT NULL,
  place_of_supply    TEXT NOT NULL,
  lines              JSONB NOT NULL,
  taxable_paise      BIGINT NOT NULL,
  cgst_paise         BIGINT NOT NULL DEFAULT 0,
  sgst_paise         BIGINT NOT NULL DEFAULT 0,
  igst_paise         BIGINT NOT NULL DEFAULT 0,
  total_paise        BIGINT NOT NULL,
  CHECK (total_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise)
);

CREATE INDEX IF NOT EXISTS idx_invoices_account ON public.invoices(account_id, issued_at DESC);

ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.invoices FROM anon, authenticated;
GRANT SELECT ON TABLE public.invoices TO authenticated;
GRANT ALL ON TABLE public.invoices TO service_role;

DROP POLICY IF EXISTS invoices_select ON public.invoices;
CREATE POLICY invoices_select ON public.invoices FOR SELECT
  USING (is_account_member(account_id));

-- ------------------------------------------------------------
-- Indian financial year label for a timestamp, in IST: '2026-27'.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.financial_year_label(p_at TIMESTAMPTZ)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN extract(month FROM (p_at AT TIME ZONE 'Asia/Kolkata')) >= 4
      THEN extract(year FROM (p_at AT TIME ZONE 'Asia/Kolkata'))::int::text || '-' ||
           right((extract(year FROM (p_at AT TIME ZONE 'Asia/Kolkata'))::int + 1)::text, 2)
    ELSE (extract(year FROM (p_at AT TIME ZONE 'Asia/Kolkata'))::int - 1)::text || '-' ||
         right(extract(year FROM (p_at AT TIME ZONE 'Asia/Kolkata'))::int::text, 2)
  END;
$$;

-- ------------------------------------------------------------
-- Issue the invoice for a paid payment_order. Idempotent: returns the
-- existing invoice if there is one. Returns NULL (issues nothing) when
-- Telesure's GSTIN / state aren't configured yet, or the order isn't paid.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.issue_invoice(p_payment_order_id UUID)
RETURNS public.invoices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv     public.invoices;
  v_order   public.payment_orders;
  v_seller  public.platform_settings;
  v_buyer   public.account_billing_profiles;
  v_account public.accounts;
  v_plan    TEXT;
  v_fy      TEXT;
  v_seq     INTEGER;
  v_pos     TEXT;
  v_desc    TEXT;
  v_cgst    BIGINT := 0;
  v_sgst    BIGINT := 0;
  v_igst    BIGINT := 0;
BEGIN
  SELECT * INTO v_inv FROM public.invoices WHERE payment_order_id = p_payment_order_id;
  IF FOUND THEN RETURN v_inv; END IF;

  SELECT * INTO v_order FROM public.payment_orders WHERE id = p_payment_order_id;
  IF NOT FOUND OR v_order.status <> 'paid' THEN RETURN NULL; END IF;
  -- No GST charged → not a tax invoice (e.g. an offline payment
  -- recorded without GST).
  IF v_order.gst_paise = 0 THEN RETURN NULL; END IF;

  SELECT * INTO v_seller FROM public.platform_settings WHERE id = 1;
  IF v_seller.gstin IS NULL OR v_seller.state_code IS NULL OR v_seller.legal_name IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_account FROM public.accounts WHERE id = v_order.account_id;
  SELECT * INTO v_buyer FROM public.account_billing_profiles WHERE account_id = v_order.account_id;

  v_pos := COALESCE(v_buyer.state_code, left(v_buyer.gstin, 2), v_seller.state_code);
  IF v_pos = v_seller.state_code THEN
    v_cgst := v_order.gst_paise / 2;
    v_sgst := v_order.gst_paise - v_cgst;
  ELSE
    v_igst := v_order.gst_paise;
  END IF;

  IF v_order.purpose = 'wallet_topup' THEN
    v_desc := 'Prepaid WhatsApp messaging credit (Telesure WACRM wallet)';
  ELSE
    SELECT name INTO v_plan FROM public.plans WHERE code = v_order.plan_code;
    v_desc := format('Telesure WACRM %s plan subscription, %s',
      COALESCE(v_plan, v_order.plan_code),
      CASE WHEN v_order.billing_cycle = 'yearly' THEN '1 year' ELSE '1 month' END)
      || COALESCE(format(' (%s to %s)',
           to_char(v_order.period_start AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY'),
           to_char(v_order.period_end AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY')), '');
  END IF;

  v_fy := public.financial_year_label(COALESCE(v_order.paid_at, NOW()));
  INSERT INTO public.invoice_sequences (financial_year, last_number) VALUES (v_fy, 0)
  ON CONFLICT (financial_year) DO NOTHING;
  -- Row lock: concurrent issues get consecutive, gap-free numbers.
  UPDATE public.invoice_sequences SET last_number = last_number + 1
  WHERE financial_year = v_fy
  RETURNING last_number INTO v_seq;

  INSERT INTO public.invoices (
    account_id, payment_order_id, number, financial_year, issued_at,
    seller, buyer, place_of_supply, lines,
    taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise)
  VALUES (
    v_order.account_id, v_order.id,
    format('%s/%s/%s', v_seller.invoice_prefix, v_fy, lpad(v_seq::text, 4, '0')),
    v_fy, COALESCE(v_order.paid_at, NOW()),
    jsonb_build_object(
      'legal_name', v_seller.legal_name, 'trade_name', v_seller.trade_name,
      'gstin', v_seller.gstin, 'pan', v_seller.pan, 'address', v_seller.address,
      'state_code', v_seller.state_code, 'email', v_seller.email, 'phone', v_seller.phone,
      'notes', v_seller.invoice_notes),
    jsonb_build_object(
      'legal_name', COALESCE(NULLIF(v_buyer.legal_name, ''), v_account.name),
      'gstin', v_buyer.gstin, 'address', v_buyer.address,
      'state_code', COALESCE(v_buyer.state_code, left(v_buyer.gstin, 2)), 'email', v_buyer.email),
    v_pos,
    jsonb_build_array(jsonb_build_object(
      'description', v_desc, 'sac', v_seller.sac_code, 'quantity', 1,
      'amount_paise', v_order.base_paise,
      'payment_method', CASE WHEN v_order.provider = 'razorpay' THEN 'Online (Razorpay)' ELSE 'Offline' END,
      'payment_reference', COALESCE(v_order.razorpay_payment_id, v_order.reference))),
    v_order.base_paise, v_cgst, v_sgst, v_igst, v_order.total_paise)
  RETURNING * INTO v_inv;
  RETURN v_inv;
END;
$$;

ALTER FUNCTION public.issue_invoice(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_invoice(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_invoice(UUID) TO service_role;

-- Backfill: invoices for every paid order that lacks one (e.g. payments
-- received before Telesure's GSTIN was entered). Returns how many.
CREATE OR REPLACE FUNCTION public.issue_missing_invoices()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE r RECORD; n INTEGER := 0; v public.invoices;
BEGIN
  FOR r IN
    SELECT o.id FROM public.payment_orders o
    LEFT JOIN public.invoices i ON i.payment_order_id = o.id
    WHERE o.status = 'paid' AND i.id IS NULL
    ORDER BY o.paid_at NULLS LAST, o.created_at
  LOOP
    v := public.issue_invoice(r.id);
    IF v.id IS NOT NULL THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END;
$$;

ALTER FUNCTION public.issue_missing_invoices() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_missing_invoices() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_missing_invoices() TO service_role;

-- ------------------------------------------------------------
-- Issue the invoice as part of every payment (redefines migration 903's
-- functions; behaviour otherwise unchanged).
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

  PERFORM public.issue_invoice(v_order.id);

  RETURN jsonb_build_object('ok', true, 'already', false, 'purpose', v_order.purpose, 'account_id', v_order.account_id);
END;
$$;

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
  -- Offline payments without GST (e.g. exempt or already invoiced
  -- elsewhere) get no tax invoice here.
  IF p_gst_paise > 0 THEN
    PERFORM public.issue_invoice(v_order.id);
  END IF;
  RETURN v_order;
END;
$$;

-- ============================================================
-- 902: Wallet + per-message charges (fork-only migration)
--
--   message_charges      one row per WhatsApp message Meta reported as
--                        delivered, with Meta's pricing category and the
--                        amount charged (0 for free messages and for
--                        clients on their own Meta billing). Usage stats
--                        for every client come from here.
--   wallet_transactions  ledger of credits (top-ups, adjustments) and
--                        debits (message charges). Amounts in paise with
--                        2 decimals, since per-message rates go below ₹1
--                        (e.g. ₹0.125 = 12.5 paise). Credits > 0, debits < 0.
--   account_wallets      cached balance, updated in the same transaction
--                        as every ledger row.
--
-- Writes go only through the SECURITY DEFINER functions below
-- (service_role); account members can read their own rows.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.account_wallets (
  account_id     UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  balance_paise  NUMERIC(14, 2) NOT NULL DEFAULT 0,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.wallet_transactions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id     UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('topup', 'adjustment', 'message_charge', 'refund')),
  amount_paise   NUMERIC(14, 2) NOT NULL CHECK (amount_paise <> 0),
  balance_after  NUMERIC(14, 2) NOT NULL,
  description    TEXT,
  -- Idempotency key for external credits (e.g. a Razorpay payment id).
  reference      TEXT,
  created_by     UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_account
  ON public.wallet_transactions(account_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wallet_transactions_reference
  ON public.wallet_transactions(account_id, reference) WHERE reference IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.message_charges (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  wamid           TEXT NOT NULL,
  category        TEXT NOT NULL,
  region          TEXT NOT NULL,
  billable        BOOLEAN NOT NULL,
  pricing_type    TEXT,
  billing_mode    TEXT NOT NULL,
  rate_inr        NUMERIC(10, 4) NOT NULL DEFAULT 0,
  amount_paise    NUMERIC(14, 2) NOT NULL DEFAULT 0,
  wallet_txn_id   UUID REFERENCES public.wallet_transactions(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT message_charges_account_wamid_key UNIQUE (account_id, wamid)
);

CREATE INDEX IF NOT EXISTS idx_message_charges_account_created
  ON public.message_charges(account_id, created_at DESC);

ALTER TABLE public.account_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_charges ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.account_wallets, public.wallet_transactions, public.message_charges FROM anon, authenticated;
GRANT SELECT ON TABLE public.account_wallets, public.wallet_transactions, public.message_charges TO authenticated;
GRANT ALL ON TABLE public.account_wallets, public.wallet_transactions, public.message_charges TO service_role;

DROP POLICY IF EXISTS account_wallets_select ON public.account_wallets;
CREATE POLICY account_wallets_select ON public.account_wallets FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS wallet_transactions_select ON public.wallet_transactions;
CREATE POLICY wallet_transactions_select ON public.wallet_transactions FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS message_charges_select ON public.message_charges;
CREATE POLICY message_charges_select ON public.message_charges FOR SELECT
  USING (is_account_member(account_id));

-- ------------------------------------------------------------
-- Ledger write: the only way balances change.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.wallet_apply(
  p_account_id   UUID,
  p_kind         TEXT,
  p_amount_paise NUMERIC,
  p_description  TEXT,
  p_reference    TEXT DEFAULT NULL,
  p_created_by   UUID DEFAULT NULL
)
RETURNS public.wallet_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_balance NUMERIC(14, 2);
  v_txn public.wallet_transactions;
BEGIN
  IF p_amount_paise IS NULL OR p_amount_paise = 0 THEN
    RAISE EXCEPTION 'wallet_apply: amount must be non-zero';
  END IF;

  -- Idempotent external credits: the same reference applies once.
  IF p_reference IS NOT NULL THEN
    SELECT * INTO v_txn FROM public.wallet_transactions
    WHERE account_id = p_account_id AND reference = p_reference;
    IF FOUND THEN
      RETURN v_txn;
    END IF;
  END IF;

  INSERT INTO public.account_wallets (account_id) VALUES (p_account_id)
  ON CONFLICT (account_id) DO NOTHING;

  -- Row lock serialises concurrent charges / top-ups on one wallet.
  UPDATE public.account_wallets
  SET balance_paise = balance_paise + p_amount_paise, updated_at = NOW()
  WHERE account_id = p_account_id
  RETURNING balance_paise INTO v_balance;

  INSERT INTO public.wallet_transactions
    (account_id, kind, amount_paise, balance_after, description, reference, created_by)
  VALUES (p_account_id, p_kind, p_amount_paise, v_balance, p_description, p_reference, p_created_by)
  RETURNING * INTO v_txn;
  RETURN v_txn;
END;
$$;

ALTER FUNCTION public.wallet_apply(UUID, TEXT, NUMERIC, TEXT, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.wallet_apply(UUID, TEXT, NUMERIC, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.wallet_apply(UUID, TEXT, NUMERIC, TEXT, TEXT, UUID) TO service_role;

-- ------------------------------------------------------------
-- Record one delivered message. Idempotent on (account, wamid): Meta
-- resends statuses, and delivered + read both carry pricing.
--
-- p_category: Meta pricing category, already normalised by the app to
--   marketing | utility | authentication | service | free
-- p_region: 'IN' or 'default'
-- Returns the charge in paise (0 when free, not wallet-billed or a repeat).
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_message_charge(
  p_account_id   UUID,
  p_wamid        TEXT,
  p_category     TEXT,
  p_region       TEXT,
  p_billable     BOOLEAN,
  p_pricing_type TEXT
)
RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mode      TEXT;
  v_card      JSONB;
  v_rate      NUMERIC(10, 4) := 0;
  v_amount    NUMERIC(14, 2) := 0;
  v_charge_id UUID;
  v_txn       public.wallet_transactions;
BEGIN
  SELECT COALESCE(s.billing_mode, 'byo_meta'), p.rate_card
  INTO v_mode, v_card
  FROM public.account_subscriptions s
  LEFT JOIN public.plans p ON p.code = s.plan_code
  WHERE s.account_id = p_account_id;
  v_mode := COALESCE(v_mode, 'byo_meta');

  IF v_mode = 'wallet' AND p_billable AND p_category <> 'free' THEN
    v_rate := COALESCE(
      NULLIF(v_card->p_region->>p_category, '')::numeric,
      NULLIF(v_card->'default'->>p_category, '')::numeric,
      0);
    v_amount := round(v_rate * 100, 2);
  END IF;

  INSERT INTO public.message_charges
    (account_id, wamid, category, region, billable, pricing_type, billing_mode, rate_inr, amount_paise)
  VALUES
    (p_account_id, p_wamid, p_category, p_region, p_billable, p_pricing_type, v_mode, v_rate, v_amount)
  ON CONFLICT (account_id, wamid) DO NOTHING
  RETURNING id INTO v_charge_id;

  IF v_charge_id IS NULL THEN
    RETURN 0; -- already recorded
  END IF;

  IF v_amount > 0 THEN
    v_txn := public.wallet_apply(
      p_account_id, 'message_charge', -v_amount,
      format('%s message (%s)', initcap(p_category), CASE WHEN p_region = 'IN' THEN 'India' ELSE 'international' END));
    UPDATE public.message_charges SET wallet_txn_id = v_txn.id WHERE id = v_charge_id;
  END IF;
  RETURN v_amount;
END;
$$;

ALTER FUNCTION public.record_message_charge(UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_message_charge(UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_message_charge(UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT) TO service_role;

-- ------------------------------------------------------------
-- Wallet state for send gating and the Billing page.
-- can_send_templates: false only for wallet-billed accounts whose
-- balance is at or below minus their credit limit.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.account_wallet_state(p_account_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'billing_mode', COALESCE(s.billing_mode, 'byo_meta'),
    'balance_paise', COALESCE(w.balance_paise, 0),
    'credit_limit_paise', COALESCE(s.credit_limit_paise, 0),
    'can_send_templates',
      COALESCE(s.billing_mode, 'byo_meta') <> 'wallet'
      OR COALESCE(w.balance_paise, 0) > -COALESCE(s.credit_limit_paise, 0)
  )
  FROM (SELECT p_account_id AS id) a
  LEFT JOIN public.account_subscriptions s ON s.account_id = a.id
  LEFT JOIN public.account_wallets w ON w.account_id = a.id;
$$;

ALTER FUNCTION public.account_wallet_state(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.account_wallet_state(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_wallet_state(UUID) TO service_role;

-- The signed-in user's own wallet state.
CREATE OR REPLACE FUNCTION public.my_wallet_state()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.account_wallet_state(pr.account_id)
  FROM public.profiles pr
  WHERE pr.user_id = auth.uid();
$$;

ALTER FUNCTION public.my_wallet_state() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.my_wallet_state() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_wallet_state() TO authenticated;

-- ------------------------------------------------------------
-- Usage totals by category for the signed-in user's account since
-- p_from (the Billing page's "this month").
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.my_usage_summary(p_from TIMESTAMPTZ)
RETURNS TABLE (category TEXT, messages BIGINT, billable BIGINT, amount_paise NUMERIC)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT c.category,
         count(*) AS messages,
         count(*) FILTER (WHERE c.billable) AS billable,
         COALESCE(sum(c.amount_paise), 0) AS amount_paise
  FROM public.message_charges c
  JOIN public.profiles pr ON pr.account_id = c.account_id AND pr.user_id = auth.uid()
  WHERE c.created_at >= p_from
  GROUP BY c.category
  ORDER BY c.category;
$$;

ALTER FUNCTION public.my_usage_summary(TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.my_usage_summary(TIMESTAMPTZ) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_usage_summary(TIMESTAMPTZ) TO authenticated;

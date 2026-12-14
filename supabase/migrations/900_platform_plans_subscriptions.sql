-- ============================================================
-- 900: Telesure platform layer (fork-only migration)
--
-- Telesure sells WACRM to client businesses. This adds the
-- platform-level tables that sit above accounts:
--
--   platform_admins        Telesure staff who can open /admin
--   plans                  sellable plans (price, limits, features,
--                          per-message rate card)
--   account_subscriptions  one row per account: plan, status,
--                          billing mode, current period
--
-- Fork migrations are numbered 900+ so upstream wacrm migrations
-- (001–8xx) keep merging without renumbering.
--
-- All three tables are service-role only: RLS is on with no
-- policies, and anon/authenticated have no grants. Clients read
-- their own access state through my_account_access() below; the
-- admin panel uses the service-role client after checking
-- platform_admins server-side.
-- ============================================================

-- ------------------------------------------------------------
-- Platform admins
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_admins (
  user_id     UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  added_by    UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_admins FROM anon, authenticated;

-- ------------------------------------------------------------
-- Plans
--
-- Prices are stored in paise (integer) to avoid float rounding.
-- `features` and `limits` are open JSON so a new gated feature
-- needs no migration; the app treats a missing feature key as off
-- and a missing limit as unlimited.
--
-- `rate_card` is the per-message price charged to wallet-billed
-- clients, in INR with up to 4 decimals, by recipient region and
-- Meta pricing category:
--   {"IN": {"marketing": 0.95, "utility": 0.13, ...},
--    "default": {...}}
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.plans (
  code                 TEXT PRIMARY KEY CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,31}$'),
  name                 TEXT NOT NULL CHECK (length(trim(name)) > 0),
  description          TEXT,
  price_monthly_paise  BIGINT NOT NULL DEFAULT 0 CHECK (price_monthly_paise >= 0),
  price_yearly_paise   BIGINT NOT NULL DEFAULT 0 CHECK (price_yearly_paise >= 0),
  features             JSONB NOT NULL DEFAULT '{}'::jsonb,
  limits               JSONB NOT NULL DEFAULT '{}'::jsonb,
  rate_card            JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active            BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order           INTEGER NOT NULL DEFAULT 0,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.plans FROM anon, authenticated;

DROP TRIGGER IF EXISTS set_updated_at ON public.plans;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.plans
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- ------------------------------------------------------------
-- Account subscriptions
--
-- status:
--   pending    signed up / invited, not yet activated by Telesure
--   trialing   trial period, ends at period_end
--   active     paid, ends at period_end (NULL = no end)
--   past_due   period ended, renewal unpaid (grace period)
--   suspended  blocked by Telesure or after grace
--   cancelled  closed account
--
-- billing_mode:
--   byo_meta   client's own WhatsApp account is billed by Meta;
--              Telesure charges the plan fee only
--   wallet     Meta bills Telesure; client pre-pays a wallet that
--              is debited per message at the plan's rate card
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.account_subscriptions (
  account_id          UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  plan_code           TEXT REFERENCES public.plans(code) ON UPDATE CASCADE ON DELETE SET NULL,
  status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'trialing', 'active', 'past_due', 'suspended', 'cancelled')),
  billing_mode        TEXT NOT NULL DEFAULT 'byo_meta'
                        CHECK (billing_mode IN ('byo_meta', 'wallet')),
  billing_cycle       TEXT NOT NULL DEFAULT 'monthly'
                        CHECK (billing_cycle IN ('monthly', 'yearly')),
  period_start        TIMESTAMPTZ,
  period_end          TIMESTAMPTZ,
  credit_limit_paise  BIGINT NOT NULL DEFAULT 0 CHECK (credit_limit_paise >= 0),
  feature_overrides   JSONB NOT NULL DEFAULT '{}'::jsonb,
  limit_overrides     JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes               TEXT,
  activated_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_account_subscriptions_status
  ON public.account_subscriptions(status, period_end);

ALTER TABLE public.account_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_subscriptions FROM anon, authenticated;

DROP TRIGGER IF EXISTS set_updated_at ON public.account_subscriptions;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.account_subscriptions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- Every new account starts 'pending' until Telesure activates it.
-- A separate trigger on accounts (rather than editing upstream's
-- handle_new_user) keeps upstream merges clean.
CREATE OR REPLACE FUNCTION public.create_pending_subscription()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.account_subscriptions (account_id, status)
  VALUES (NEW.id, 'pending')
  ON CONFLICT (account_id) DO NOTHING;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.create_pending_subscription() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_pending_subscription() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_account_created_subscription ON public.accounts;
CREATE TRIGGER on_account_created_subscription
  AFTER INSERT ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.create_pending_subscription();

-- ------------------------------------------------------------
-- Starter plans. Prices and rates are placeholders for Telesure
-- to edit in /admin/plans; they are not referenced by code.
-- ------------------------------------------------------------
INSERT INTO public.plans (code, name, description, price_monthly_paise, price_yearly_paise, features, limits, rate_card, sort_order)
VALUES
  ('starter', 'Starter', 'Shared inbox, broadcasts and templates for small teams.',
   149900, 1618900,
   '{"broadcasts": true, "scheduling": false, "automations": true, "flows": false, "ai": false, "api": false}',
   '{"max_agents": 5, "max_contacts": 10000}',
   '{"IN": {"marketing": 0.95, "utility": 0.13, "authentication": 0.13, "service": 0.13}, "default": {"marketing": 0, "utility": 0, "authentication": 0, "service": 0}}',
   10),
  ('growth', 'Growth', 'Adds scheduling, chatbot flows and the API.',
   299900, 3238900,
   '{"broadcasts": true, "scheduling": true, "automations": true, "flows": true, "ai": false, "api": true}',
   '{"max_agents": 10, "max_contacts": 50000}',
   '{"IN": {"marketing": 0.93, "utility": 0.13, "authentication": 0.13, "service": 0.13}, "default": {"marketing": 0, "utility": 0, "authentication": 0, "service": 0}}',
   20),
  ('enterprise', 'Enterprise', 'Everything, including the AI agent.',
   899900, 9718900,
   '{"broadcasts": true, "scheduling": true, "automations": true, "flows": true, "ai": true, "api": true}',
   '{"max_agents": 50}',
   '{"IN": {"marketing": 0.90, "utility": 0.125, "authentication": 0.125, "service": 0.125}, "default": {"marketing": 0, "utility": 0, "authentication": 0, "service": 0}}',
   30)
ON CONFLICT (code) DO NOTHING;

-- Accounts that already exist keep working: active on the top plan.
INSERT INTO public.account_subscriptions (account_id, plan_code, status, activated_at, notes)
SELECT a.id, 'enterprise', 'active', NOW(), 'Existing account at migration 900'
FROM public.accounts a
ON CONFLICT (account_id) DO NOTHING;

-- Explicit grants: default privileges (migration 064) only cover
-- tables created by `postgres`, and the CLI may apply migrations
-- through a different login role.
GRANT ALL ON TABLE public.platform_admins, public.plans, public.account_subscriptions TO service_role;

-- ------------------------------------------------------------
-- Helpers
-- ------------------------------------------------------------

-- Whether the caller is Telesure staff.
CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = auth.uid());
$$;

ALTER FUNCTION public.is_platform_admin() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_platform_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_platform_admin() TO authenticated, service_role;

-- Effective access for one account: the stored status, except that
-- an active/trialing subscription whose period has ended reads as
-- 'expired'. Features and limits are the plan's, with the account's
-- overrides applied on top.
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
      WHEN s.status IN ('active', 'trialing')
           AND s.period_end IS NOT NULL AND s.period_end < NOW() THEN 'expired'
      ELSE s.status
    END,
    'stored_status', s.status,
    'plan_code', s.plan_code,
    'plan_name', p.name,
    'billing_mode', COALESCE(s.billing_mode, 'byo_meta'),
    'billing_cycle', COALESCE(s.billing_cycle, 'monthly'),
    'period_end', s.period_end,
    'features', COALESCE(p.features, '{}'::jsonb) || COALESCE(s.feature_overrides, '{}'::jsonb),
    'limits', COALESCE(p.limits, '{}'::jsonb) || COALESCE(s.limit_overrides, '{}'::jsonb)
  )
  FROM (SELECT p_account_id AS id) a
  LEFT JOIN public.account_subscriptions s ON s.account_id = a.id
  LEFT JOIN public.plans p ON p.code = s.plan_code;
$$;

ALTER FUNCTION public.account_access(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.account_access(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_access(UUID) TO service_role;

-- The signed-in user's own access state (for the dashboard gate).
CREATE OR REPLACE FUNCTION public.my_account_access()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.account_access(pr.account_id)
         || jsonb_build_object('is_platform_admin', public.is_platform_admin())
  FROM public.profiles pr
  WHERE pr.user_id = auth.uid();
$$;

ALTER FUNCTION public.my_account_access() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.my_account_access() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_account_access() TO authenticated;

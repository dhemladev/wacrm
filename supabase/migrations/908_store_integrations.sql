-- ============================================================
-- 908: Shopify / WooCommerce store integrations (fork-only)
--
--   plans.features          gains `store_integrations`: off on Starter,
--                           on for every other plan (editable in
--                           /admin/plans).
--   store_connections       one connected store per row. Members can
--                           read it; only the server (service role)
--                           writes it, after checking owner/admin.
--   store_connection_secrets the store's access token, API secret and
--                           webhook secret, encrypted by the app.
--                           Service role only: no member can ever
--                           select it.
--   store_orders            orders seen from the store, for "only send
--                           each update once" and the recent-orders
--                           list. Server-written, member-readable.
--   store_checkouts         Shopify checkouts, for abandoned-cart
--                           reminders. Server-written, member-readable.
--   store_webhook_events    webhook ids already handled (repeat skip).
--                           Service role only.
-- ============================================================

UPDATE public.plans
SET features = features || jsonb_build_object('store_integrations', code <> 'starter')
WHERE NOT (features ? 'store_integrations');

CREATE TABLE IF NOT EXISTS public.store_connections (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  provider      TEXT NOT NULL CHECK (provider IN ('shopify', 'woocommerce')),
  store_url     TEXT NOT NULL CHECK (store_url ~ '^https://[^/]+'),
  display_name  TEXT NOT NULL DEFAULT '' CHECK (length(display_name) <= 200),
  settings      JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'error', 'disconnected')),
  webhook_ids   JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_event_at TIMESTAMPTZ,
  last_error    TEXT,
  created_by    UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS store_connections_account_store
  ON public.store_connections(account_id, provider, lower(store_url));

CREATE TABLE IF NOT EXISTS public.store_connection_secrets (
  connection_id      UUID PRIMARY KEY REFERENCES public.store_connections(id) ON DELETE CASCADE,
  access_token_enc   TEXT NOT NULL,
  api_secret_enc     TEXT,
  webhook_secret_enc TEXT NOT NULL,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.store_orders (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  connection_id      UUID NOT NULL REFERENCES public.store_connections(id) ON DELETE CASCADE,
  external_id        TEXT NOT NULL,
  number             TEXT NOT NULL DEFAULT '',
  contact_id         UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  phone              TEXT,
  customer_name      TEXT,
  currency           TEXT NOT NULL DEFAULT 'INR',
  total              NUMERIC(14, 2) NOT NULL DEFAULT 0,
  payment_method     TEXT,
  is_cod             BOOLEAN NOT NULL DEFAULT false,
  financial_status   TEXT,
  fulfillment_status TEXT,
  tracking_url       TEXT,
  tracking_number    TEXT,
  status_url         TEXT,
  items              TEXT,
  delivered          BOOLEAN NOT NULL DEFAULT false,
  cancelled          BOOLEAN NOT NULL DEFAULT false,
  last_notified      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (connection_id, external_id)
);

CREATE INDEX IF NOT EXISTS store_orders_account_recent
  ON public.store_orders(account_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.store_checkouts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  connection_id UUID NOT NULL REFERENCES public.store_connections(id) ON DELETE CASCADE,
  token         TEXT NOT NULL,
  phone         TEXT NOT NULL,
  customer_name TEXT,
  contact_id    UUID REFERENCES public.contacts(id) ON DELETE SET NULL,
  total         NUMERIC(14, 2) NOT NULL DEFAULT 0,
  currency      TEXT NOT NULL DEFAULT 'INR',
  items         TEXT,
  checkout_url  TEXT,
  completed_at  TIMESTAMPTZ,
  notified_at   TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (connection_id, token)
);

-- The abandoned-cart sweep: open, not yet reminded.
CREATE INDEX IF NOT EXISTS store_checkouts_pending
  ON public.store_checkouts(updated_at)
  WHERE completed_at IS NULL AND notified_at IS NULL;

CREATE TABLE IF NOT EXISTS public.store_webhook_events (
  connection_id UUID NOT NULL REFERENCES public.store_connections(id) ON DELETE CASCADE,
  event_id      TEXT NOT NULL,
  received_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (connection_id, event_id)
);

CREATE INDEX IF NOT EXISTS store_webhook_events_received
  ON public.store_webhook_events(received_at);

-- ── Access ──────────────────────────────────────────────────
ALTER TABLE public.store_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_connection_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_checkouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.store_connections, public.store_connection_secrets,
  public.store_orders, public.store_checkouts, public.store_webhook_events
  FROM anon, authenticated;
GRANT SELECT ON TABLE public.store_connections, public.store_orders, public.store_checkouts
  TO authenticated;
GRANT ALL ON TABLE public.store_connections, public.store_connection_secrets,
  public.store_orders, public.store_checkouts, public.store_webhook_events
  TO service_role;

DROP POLICY IF EXISTS store_connections_select ON public.store_connections;
CREATE POLICY store_connections_select ON public.store_connections FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS store_orders_select ON public.store_orders;
CREATE POLICY store_orders_select ON public.store_orders FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS store_checkouts_select ON public.store_checkouts;
CREATE POLICY store_checkouts_select ON public.store_checkouts FOR SELECT
  USING (is_account_member(account_id));
-- store_connection_secrets and store_webhook_events: no policies, so
-- only the service role (which bypasses RLS) can touch them.

-- ── Plan check ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.enforce_plan_store_connections()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Disconnecting must always work, even after a downgrade.
  IF NEW.status <> 'disconnected'
     AND NOT public.account_has_feature(NEW.account_id, 'store_integrations') THEN
    PERFORM public.raise_plan_error('Store integrations', NEW.account_id);
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.enforce_plan_store_connections() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_plan_store_connections() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_plan ON public.store_connections;
-- Only connecting (insert) or reconnecting (status change) needs the
-- plan; routine bookkeeping updates (last_event_at) must not fail after
-- a downgrade. The webhook routes skip events when the plan lacks it.
CREATE TRIGGER enforce_plan BEFORE INSERT OR UPDATE OF status, store_url ON public.store_connections
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_store_connections();

-- ── Send-once claim ─────────────────────────────────────────
-- Shopify often delivers "order created" and "order updated" at the
-- same moment. Each order update (placed / shipped / delivered /
-- cancelled) is claimed with one atomic UPDATE; only the caller that
-- gets TRUE sends the WhatsApp message.
CREATE OR REPLACE FUNCTION public.claim_store_order_event(p_order_id UUID, p_event TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_claimed BOOLEAN;
BEGIN
  IF p_event NOT IN ('placed', 'shipped', 'delivered', 'cancelled') THEN
    RETURN FALSE;
  END IF;
  UPDATE public.store_orders
  SET last_notified = last_notified || jsonb_build_object(p_event, NOW())
  WHERE id = p_order_id AND NOT (last_notified ? p_event)
  RETURNING TRUE INTO v_claimed;
  RETURN COALESCE(v_claimed, FALSE);
END;
$$;

ALTER FUNCTION public.claim_store_order_event(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_store_order_event(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_store_order_event(UUID, TEXT) TO service_role;

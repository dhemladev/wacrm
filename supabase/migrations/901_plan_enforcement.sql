-- ============================================================
-- 901: Plan enforcement (fork-only migration)
--
-- Enforces each client's plan (migration 900) in the database, because
-- much of the app writes straight from the browser through RLS:
--
--   feature      enforced on
--   broadcasts   INSERT into broadcasts
--   scheduling   INSERT into broadcasts with scheduled_at / 'scheduled'
--   automations  automations turned on (is_active = true)
--   flows        flows published (status = 'active')
--   ai           ai_configs turned on (is_active / auto_reply_enabled)
--   api          INSERT into api_keys and webhook_endpoints
--
--   limit         enforced on
--   max_contacts  contacts created by users (UI, imports). Contacts the
--                 WhatsApp webhook creates for inbound customers run as
--                 service_role and are never blocked, so no customer
--                 message is dropped because of a plan limit.
--   max_agents    members joining an account (profiles.account_id
--                 changes) and new team invitations (members plus open
--                 invites).
--
-- Every check also requires a usable account (active, trial or payment
-- due); pending / suspended / expired accounts can't create these.
-- Existing rows are never touched: a downgrade blocks new activations,
-- and the app stops running features the plan no longer includes.
--
-- Errors are raised with SQLSTATE P0001 and a sentence the UI shows
-- as-is; HINT carries a machine-readable code.
-- ============================================================

-- ------------------------------------------------------------
-- Helpers
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.account_can_use(p_account_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (public.account_access(p_account_id)->>'status') IN ('active', 'trialing', 'past_due');
$$;

CREATE OR REPLACE FUNCTION public.account_has_feature(p_account_id UUID, p_feature TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.account_can_use(p_account_id)
     AND COALESCE((public.account_access(p_account_id)->'features'->>p_feature)::boolean, false);
$$;

-- A numeric limit, or NULL when the plan sets none (unlimited).
CREATE OR REPLACE FUNCTION public.account_limit(p_account_id UUID, p_limit TEXT)
RETURNS BIGINT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN jsonb_typeof(public.account_access(p_account_id)->'limits'->p_limit) = 'number'
    THEN (public.account_access(p_account_id)->'limits'->>p_limit)::numeric::bigint
  END;
$$;

DO $$
DECLARE fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY['account_can_use(uuid)', 'account_has_feature(uuid, text)', 'account_limit(uuid, text)']
  LOOP
    EXECUTE format('ALTER FUNCTION public.%s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', fn);
  END LOOP;
END $$;

-- Raise the standard "not in your plan" error.
CREATE OR REPLACE FUNCTION public.raise_plan_error(p_feature_label TEXT, p_account_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.account_can_use(p_account_id) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = 'Your account is not active. Contact Telesure to activate or renew it.',
      HINT = 'account_inactive';
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = 'P0001',
    MESSAGE = format('%s is not included in your plan. Contact Telesure to upgrade.', p_feature_label),
    HINT = 'plan_feature';
END;
$$;

ALTER FUNCTION public.raise_plan_error(TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.raise_plan_error(TEXT, UUID) FROM PUBLIC, anon, authenticated;

-- ------------------------------------------------------------
-- Feature triggers
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enforce_plan_broadcasts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.account_has_feature(NEW.account_id, 'broadcasts') THEN
    PERFORM public.raise_plan_error('Broadcasting', NEW.account_id);
  END IF;
  IF (NEW.scheduled_at IS NOT NULL OR NEW.status = 'scheduled')
     AND NOT public.account_has_feature(NEW.account_id, 'scheduling') THEN
    PERFORM public.raise_plan_error('Scheduled broadcasting', NEW.account_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_plan ON public.broadcasts;
CREATE TRIGGER enforce_plan BEFORE INSERT ON public.broadcasts
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_broadcasts();

CREATE OR REPLACE FUNCTION public.enforce_plan_automations()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.is_active
     AND (TG_OP = 'INSERT' OR NOT OLD.is_active)
     AND NOT public.account_has_feature(NEW.account_id, 'automations') THEN
    PERFORM public.raise_plan_error('Automations', NEW.account_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_plan ON public.automations;
CREATE TRIGGER enforce_plan BEFORE INSERT OR UPDATE OF is_active ON public.automations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_automations();

CREATE OR REPLACE FUNCTION public.enforce_plan_flows()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'active'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'active')
     AND NOT public.account_has_feature(NEW.account_id, 'flows') THEN
    PERFORM public.raise_plan_error('Chatbot flows', NEW.account_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_plan ON public.flows;
CREATE TRIGGER enforce_plan BEFORE INSERT OR UPDATE OF status ON public.flows
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_flows();

CREATE OR REPLACE FUNCTION public.enforce_plan_ai()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF (NEW.is_active OR NEW.auto_reply_enabled)
     AND (TG_OP = 'INSERT'
          OR (NEW.is_active AND NOT OLD.is_active)
          OR (NEW.auto_reply_enabled AND NOT OLD.auto_reply_enabled))
     AND NOT public.account_has_feature(NEW.account_id, 'ai') THEN
    PERFORM public.raise_plan_error('The AI agent', NEW.account_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_plan ON public.ai_configs;
CREATE TRIGGER enforce_plan BEFORE INSERT OR UPDATE OF is_active, auto_reply_enabled ON public.ai_configs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_ai();

CREATE OR REPLACE FUNCTION public.enforce_plan_api()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.account_has_feature(NEW.account_id, 'api') THEN
    PERFORM public.raise_plan_error('API access', NEW.account_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_plan ON public.api_keys;
CREATE TRIGGER enforce_plan BEFORE INSERT ON public.api_keys
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_api();

DROP TRIGGER IF EXISTS enforce_plan ON public.webhook_endpoints;
CREATE TRIGGER enforce_plan BEFORE INSERT ON public.webhook_endpoints
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_api();

-- ------------------------------------------------------------
-- Contact limit
--
-- Statement-level with a transition table: one count per INSERT
-- statement, so a 10,000-row import costs one query per account, not
-- one per row. Raising rolls the whole statement back.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_plan_contact_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r RECORD;
  v_limit BIGINT;
  v_total BIGINT;
BEGIN
  -- Inbound customers (webhook, service_role) are never blocked.
  IF auth.role() = 'service_role' THEN
    RETURN NULL;
  END IF;
  FOR r IN SELECT DISTINCT account_id FROM new_contacts WHERE account_id IS NOT NULL LOOP
    v_limit := public.account_limit(r.account_id, 'max_contacts');
    CONTINUE WHEN v_limit IS NULL;
    SELECT count(*) INTO v_total FROM public.contacts WHERE account_id = r.account_id;
    IF v_total > v_limit THEN
      RAISE EXCEPTION USING
        ERRCODE = 'P0001',
        MESSAGE = format(
          'Your plan allows %s contacts and this would make %s. Contact Telesure to upgrade.',
          v_limit, v_total),
        HINT = 'plan_limit_contacts';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS enforce_plan_contact_limit ON public.contacts;
CREATE TRIGGER enforce_plan_contact_limit
  AFTER INSERT ON public.contacts
  REFERENCING NEW TABLE AS new_contacts
  FOR EACH STATEMENT EXECUTE FUNCTION public.enforce_plan_contact_limit();

-- ------------------------------------------------------------
-- User (seat) limit
-- ------------------------------------------------------------

-- Members joining an account (team invitation redeemed, ownership
-- moves). A brand-new user's profile is an INSERT into their own new
-- account and isn't counted here.
CREATE OR REPLACE FUNCTION public.enforce_plan_seat_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit BIGINT;
  v_members BIGINT;
BEGIN
  IF NEW.account_id IS NULL OR NEW.account_id IS NOT DISTINCT FROM OLD.account_id THEN
    RETURN NEW;
  END IF;
  v_limit := public.account_limit(NEW.account_id, 'max_agents');
  IF v_limit IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO v_members
  FROM public.profiles
  WHERE account_id = NEW.account_id AND user_id <> NEW.user_id;
  IF v_members + 1 > v_limit THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = format('This team already has %s of %s users allowed by its plan. Ask the account owner to contact Telesure.', v_members, v_limit),
      HINT = 'plan_limit_agents';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_plan_seat_limit ON public.profiles;
CREATE TRIGGER enforce_plan_seat_limit
  BEFORE UPDATE OF account_id ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_seat_limit();

-- New team invitations: members plus open (unaccepted, unexpired)
-- invitations may not exceed the limit, so owners find out when
-- inviting rather than when the invitee tries to join.
CREATE OR REPLACE FUNCTION public.enforce_plan_invitation_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit BIGINT;
  v_members BIGINT;
  v_open BIGINT;
BEGIN
  IF NOT public.account_can_use(NEW.account_id) THEN
    PERFORM public.raise_plan_error('Inviting team members', NEW.account_id);
  END IF;
  v_limit := public.account_limit(NEW.account_id, 'max_agents');
  IF v_limit IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT count(*) INTO v_members FROM public.profiles WHERE account_id = NEW.account_id;
  SELECT count(*) INTO v_open
  FROM public.account_invitations
  WHERE account_id = NEW.account_id AND accepted_at IS NULL AND expires_at > NOW();
  IF v_members + v_open + 1 > v_limit THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      MESSAGE = format(
        'Your plan allows %s users. You have %s, plus %s open invitations. Revoke an invitation or contact Telesure to upgrade.',
        v_limit, v_members, v_open),
      HINT = 'plan_limit_agents';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_plan_invitation_limit ON public.account_invitations;
CREATE TRIGGER enforce_plan_invitation_limit
  BEFORE INSERT ON public.account_invitations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_invitation_limit();

DO $$
DECLARE fn TEXT;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'enforce_plan_broadcasts()', 'enforce_plan_automations()', 'enforce_plan_flows()',
    'enforce_plan_ai()', 'enforce_plan_api()', 'enforce_plan_contact_limit()',
    'enforce_plan_seat_limit()', 'enforce_plan_invitation_limit()'
  ]
  LOOP
    EXECUTE format('ALTER FUNCTION public.%s OWNER TO postgres', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', fn);
  END LOOP;
END $$;

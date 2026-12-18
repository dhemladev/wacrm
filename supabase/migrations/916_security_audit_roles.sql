-- ============================================================
-- 916: Two-factor login, audit log, custom roles (fork-only)
--
-- 2FA (TOTP, Supabase Auth MFA)
--   accounts.require_2fa       owner switch: every member must use 2FA.
--   mfa_satisfied(account)     true when the session is AAL2, or when the
--                              user has no verified factor and the
--                              account does not require 2FA.
--   is_account_member()        now also requires mfa_satisfied(), so a
--                              password-only session of a 2FA user can
--                              read nothing through RLS (not just the UI).
--
-- Custom roles
--   account_roles              named roles on top of Agent / Viewer with
--                              permission switches; profiles.custom_role_id.
--   has_permission(acct, key)  owner/admin: always; else the custom
--                              role's switch, else the base role default.
--   RLS                        "only my chats" (chats_all off), contact
--                              delete, broadcast create, automation edit
--                              and template edit follow the switches.
--
-- Audit log
--   audit_log                  who changed what, kept 1 year; owners and
--                              admins read it; nobody edits it.
--   triggers                   numbers, members/roles, templates,
--                              broadcasts, automations, flows, forms,
--                              tags, fields, webhooks, API keys, store/CRM
--                              connections, workspace settings, contact
--                              deletes, 2FA changes and sign-ins.
-- ============================================================

-- ── 2FA ─────────────────────────────────────────────────────
ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS require_2fa BOOLEAN NOT NULL DEFAULT FALSE;

CREATE OR REPLACE FUNCTION public.mfa_satisfied(p_account UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NULL
      OR COALESCE(auth.jwt()->>'aal', 'aal1') = 'aal2'
      OR (
        NOT EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = auth.uid() AND f.status = 'verified')
        AND NOT COALESCE((SELECT a.require_2fa FROM public.accounts a WHERE a.id = p_account), FALSE)
      );
$$;
ALTER FUNCTION public.mfa_satisfied(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.mfa_satisfied(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mfa_satisfied(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_account_member(
  target_account_id UUID,
  min_role account_role_enum DEFAULT 'viewer'::account_role_enum
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM profiles p
    WHERE p.user_id = auth.uid()
      AND p.account_id = target_account_id
      AND CASE p.account_role
            WHEN 'owner'  THEN 4
            WHEN 'admin'  THEN 3
            WHEN 'agent'  THEN 2
            WHEN 'viewer' THEN 1
          END
        >=
          CASE min_role
            WHEN 'owner'  THEN 4
            WHEN 'admin'  THEN 3
            WHEN 'agent'  THEN 2
            WHEN 'viewer' THEN 1
          END
  )
  -- Telesure R5: a 2FA user must have verified the second factor.
  AND public.mfa_satisfied(target_account_id);
$$;

-- What the app needs to route a signed-in user (own row only).
CREATE OR REPLACE FUNCTION public.my_mfa_status()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'has_factor', EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = auth.uid() AND f.status = 'verified'),
    'account_requires', COALESCE((
      SELECT a.require_2fa FROM public.profiles p JOIN public.accounts a ON a.id = p.account_id
      WHERE p.user_id = auth.uid()
    ), FALSE),
    'platform_admin', EXISTS (SELECT 1 FROM public.platform_admins pa WHERE pa.user_id = auth.uid())
  );
$$;
ALTER FUNCTION public.my_mfa_status() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.my_mfa_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_mfa_status() TO authenticated;

-- Only the owner may change require_2fa (admins can edit other settings).
CREATE OR REPLACE FUNCTION public.guard_require_2fa()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.require_2fa IS DISTINCT FROM OLD.require_2fa
     AND auth.uid() IS NOT NULL
     AND NOT public.is_account_member(NEW.id, 'owner') THEN
    RAISE EXCEPTION 'Only the workspace owner can change the 2FA requirement' USING ERRCODE = '42501';
  END IF;
  -- Turning it on: the owner must already be signed in with 2FA, so the
  -- switch can never lock the workspace out.
  IF NEW.require_2fa AND NOT COALESCE(OLD.require_2fa, FALSE) AND auth.uid() IS NOT NULL
     AND COALESCE(auth.jwt()->>'aal', 'aal1') <> 'aal2' THEN
    RAISE EXCEPTION 'Turn on two-factor login for your own account first' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.guard_require_2fa() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_require_2fa() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS guard_require_2fa ON public.accounts;
CREATE TRIGGER guard_require_2fa BEFORE UPDATE OF require_2fa ON public.accounts
  FOR EACH ROW EXECUTE FUNCTION public.guard_require_2fa();

-- ── Custom roles ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.account_roles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name        TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  base_role   account_role_enum NOT NULL CHECK (base_role IN ('agent', 'viewer')),
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(permissions) = 'object'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS account_roles_name ON public.account_roles(account_id, lower(name));

ALTER TABLE public.account_roles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_roles FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.account_roles TO authenticated;
GRANT ALL ON TABLE public.account_roles TO service_role;
DROP POLICY IF EXISTS account_roles_select ON public.account_roles;
CREATE POLICY account_roles_select ON public.account_roles FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS account_roles_write ON public.account_roles;
CREATE POLICY account_roles_write ON public.account_roles FOR ALL
  USING (is_account_member(account_id, 'admin')) WITH CHECK (is_account_member(account_id, 'admin'));

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS custom_role_id UUID REFERENCES public.account_roles(id) ON DELETE SET NULL;

-- Give a member a custom role (or none). Admins only; never owners or
-- admins; the member's base role follows the custom role.
CREATE OR REPLACE FUNCTION public.set_member_custom_role(p_user_id UUID, p_role_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account UUID;
  v_target_role account_role_enum;
  v_base account_role_enum;
BEGIN
  SELECT account_id INTO v_account FROM public.profiles WHERE user_id = auth.uid();
  IF v_account IS NULL OR NOT public.is_account_member(v_account, 'admin') THEN
    RAISE EXCEPTION 'Only owners and admins can change roles' USING ERRCODE = '42501';
  END IF;
  SELECT account_role INTO v_target_role FROM public.profiles WHERE user_id = p_user_id AND account_id = v_account;
  IF v_target_role IS NULL THEN
    RAISE EXCEPTION 'Member not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_target_role IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Owners and admins have every permission; change their role first' USING ERRCODE = '22023';
  END IF;
  IF p_role_id IS NULL THEN
    UPDATE public.profiles SET custom_role_id = NULL WHERE user_id = p_user_id;
    RETURN;
  END IF;
  SELECT base_role INTO v_base FROM public.account_roles WHERE id = p_role_id AND account_id = v_account;
  IF v_base IS NULL THEN
    RAISE EXCEPTION 'Role not found' USING ERRCODE = 'P0002';
  END IF;
  UPDATE public.profiles SET custom_role_id = p_role_id, account_role = v_base WHERE user_id = p_user_id;
END;
$$;
ALTER FUNCTION public.set_member_custom_role(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_member_custom_role(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_member_custom_role(UUID, UUID) TO authenticated;

-- Defaults match what Agent and Viewer could do before custom roles.
CREATE OR REPLACE FUNCTION public.role_permission_default(p_role account_role_enum, p_key TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_role IN ('owner', 'admin') THEN TRUE
    WHEN p_role = 'agent' THEN p_key IN ('chats_all', 'contacts_export', 'contacts_delete', 'broadcasts_send', 'automations_manage')
    ELSE p_key = 'chats_all'
  END;
$$;

CREATE OR REPLACE FUNCTION public.has_permission(p_account UUID, p_key TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((
    SELECT CASE
      WHEN p.account_role IN ('owner', 'admin') THEN TRUE
      WHEN r.id IS NOT NULL AND r.permissions ? p_key THEN COALESCE((r.permissions->>p_key)::boolean, FALSE)
      ELSE public.role_permission_default(p.account_role, p_key)
    END
    FROM public.profiles p
    LEFT JOIN public.account_roles r ON r.id = p.custom_role_id AND r.account_id = p.account_id
    WHERE p.user_id = auth.uid() AND p.account_id = p_account
  ), FALSE)
  AND public.mfa_satisfied(p_account);
$$;
ALTER FUNCTION public.has_permission(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.has_permission(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_permission(UUID, TEXT) TO authenticated, service_role;

-- Only my chats: assigned to me or unassigned, unless chats_all.
DROP POLICY IF EXISTS conversations_select ON public.conversations;
CREATE POLICY conversations_select ON public.conversations FOR SELECT USING (
  is_account_member(account_id)
  AND (assigned_agent_id IS NULL OR assigned_agent_id = auth.uid() OR has_permission(account_id, 'chats_all'))
);
DROP POLICY IF EXISTS conversations_update ON public.conversations;
CREATE POLICY conversations_update ON public.conversations FOR UPDATE USING (
  is_account_member(account_id, 'agent')
  AND (assigned_agent_id IS NULL OR assigned_agent_id = auth.uid() OR has_permission(account_id, 'chats_all'))
)
-- Postgres also requires the updated row to stay visible, so an agent
-- limited to their own chats can unassign a chat but not hand it to a
-- colleague (an admin or an unrestricted agent does that).
WITH CHECK (is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS contacts_delete ON public.contacts;
CREATE POLICY contacts_delete ON public.contacts FOR DELETE
  USING (is_account_member(account_id, 'agent') AND has_permission(account_id, 'contacts_delete'));

DROP POLICY IF EXISTS broadcasts_insert ON public.broadcasts;
CREATE POLICY broadcasts_insert ON public.broadcasts FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent') AND has_permission(account_id, 'broadcasts_send'));

DROP POLICY IF EXISTS automations_insert ON public.automations;
CREATE POLICY automations_insert ON public.automations FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent') AND has_permission(account_id, 'automations_manage'));
DROP POLICY IF EXISTS automations_update ON public.automations;
CREATE POLICY automations_update ON public.automations FOR UPDATE
  USING (is_account_member(account_id, 'agent') AND has_permission(account_id, 'automations_manage'));
DROP POLICY IF EXISTS automations_delete ON public.automations;
CREATE POLICY automations_delete ON public.automations FOR DELETE
  USING (is_account_member(account_id, 'agent') AND has_permission(account_id, 'automations_manage'));
DROP POLICY IF EXISTS automation_steps_modify ON public.automation_steps;
CREATE POLICY automation_steps_modify ON public.automation_steps FOR ALL
  USING (EXISTS (SELECT 1 FROM public.automations a WHERE a.id = automation_steps.automation_id
                 AND is_account_member(a.account_id, 'agent') AND has_permission(a.account_id, 'automations_manage')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.automations a WHERE a.id = automation_steps.automation_id
                 AND is_account_member(a.account_id, 'agent') AND has_permission(a.account_id, 'automations_manage')));

DROP POLICY IF EXISTS message_templates_insert ON public.message_templates;
CREATE POLICY message_templates_insert ON public.message_templates FOR INSERT WITH CHECK (
  is_account_member(account_id, 'admin')
  OR (is_account_member(account_id, 'agent') AND has_permission(account_id, 'templates_manage'))
);
DROP POLICY IF EXISTS message_templates_update ON public.message_templates;
CREATE POLICY message_templates_update ON public.message_templates FOR UPDATE USING (
  is_account_member(account_id, 'admin')
  OR (is_account_member(account_id, 'agent') AND has_permission(account_id, 'templates_manage'))
);
DROP POLICY IF EXISTS message_templates_delete ON public.message_templates;
CREATE POLICY message_templates_delete ON public.message_templates FOR DELETE USING (
  is_account_member(account_id, 'admin')
  OR (is_account_member(account_id, 'agent') AND has_permission(account_id, 'templates_manage'))
);

-- ── Audit log ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.audit_log (
  id            BIGSERIAL PRIMARY KEY,
  account_id    UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_label   TEXT CHECK (length(actor_label) <= 100),
  action        TEXT NOT NULL CHECK (length(action) <= 80),
  target_type   TEXT CHECK (length(target_type) <= 40),
  target_id     TEXT CHECK (length(target_id) <= 100),
  summary       TEXT CHECK (length(summary) <= 300),
  details       JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip            TEXT CHECK (length(ip) <= 64),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_log_account_time ON public.audit_log(account_id, created_at DESC);

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.audit_log FROM anon, authenticated;
GRANT SELECT ON TABLE public.audit_log TO authenticated;
GRANT ALL ON TABLE public.audit_log TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.audit_log_id_seq TO service_role;
DROP POLICY IF EXISTS audit_log_select ON public.audit_log;
CREATE POLICY audit_log_select ON public.audit_log FOR SELECT USING (is_account_member(account_id, 'admin'));

-- Generic row trigger. TG_ARGV[0] = entity label ('automation', ...).
-- Logs inserts, deletes, and updates by a signed-in person (system
-- bookkeeping updates are skipped). Only column NAMES are recorded,
-- never values, so secrets never reach the log.
CREATE OR REPLACE FUNCTION public.audit_row_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_new JSONB := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  v_old JSONB := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  v_row JSONB;
  v_account UUID;
  v_actor UUID := auth.uid();
  v_changed TEXT[];
  v_entity TEXT := TG_ARGV[0];
  v_summary TEXT;
BEGIN
  v_row := COALESCE(v_new, v_old);
  v_account := CASE WHEN TG_TABLE_NAME = 'accounts' THEN (v_row->>'id')::uuid ELSE (v_row->>'account_id')::uuid END;
  IF v_account IS NULL THEN RETURN NULL; END IF;

  IF TG_OP = 'UPDATE' THEN
    IF v_actor IS NULL THEN RETURN NULL; END IF;
    SELECT array_agg(k ORDER BY k) INTO v_changed
    FROM jsonb_object_keys(v_new) AS k
    WHERE v_new->k IS DISTINCT FROM v_old->k
      AND k NOT IN ('updated_at', 'last_error', 'last_message_text', 'unread_count', 'status_reason')
      AND k !~ '(_at|_count|_counts|_until)$';
    IF v_changed IS NULL THEN RETURN NULL; END IF;
  END IF;

  IF v_actor IS NULL AND TG_OP = 'INSERT' AND v_row ? 'created_by' THEN
    v_actor := NULLIF(v_row->>'created_by', '')::uuid;
  END IF;

  v_summary := COALESCE(v_row->>'name', v_row->>'title', v_row->>'template_name', v_row->>'display_name',
                        v_row->>'field_name', v_row->>'url', v_row->>'email', v_row->>'phone',
                        v_row->>'phone_number_id', v_row->>'key_prefix');

  INSERT INTO public.audit_log (account_id, actor_user_id, actor_label, action, target_type, target_id, summary, details)
  VALUES (
    v_account,
    v_actor,
    CASE WHEN v_actor IS NULL THEN 'System / API' END,
    v_entity || '.' || CASE TG_OP WHEN 'INSERT' THEN 'created' WHEN 'UPDATE' THEN 'updated' ELSE 'deleted' END,
    v_entity,
    left(v_row->>'id', 100),
    left(v_summary, 300),
    CASE WHEN v_changed IS NOT NULL THEN jsonb_build_object('changed', to_jsonb(v_changed)) ELSE '{}'::jsonb END
  );
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'audit failed on %: %', TG_TABLE_NAME, SQLERRM;
  RETURN NULL;
END;
$$;
ALTER FUNCTION public.audit_row_change() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.audit_row_change() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  t TEXT[];
BEGIN
  FOREACH t SLICE 1 IN ARRAY ARRAY[
    ['whatsapp_config', 'whatsapp_number', 'INSERT OR UPDATE OR DELETE'],
    ['message_templates', 'template', 'INSERT OR UPDATE OR DELETE'],
    ['broadcasts', 'broadcast', 'INSERT OR DELETE'],
    ['automations', 'automation', 'INSERT OR UPDATE OR DELETE'],
    ['flows', 'chatbot_flow', 'INSERT OR UPDATE OR DELETE'],
    ['whatsapp_forms', 'form', 'INSERT OR UPDATE OR DELETE'],
    ['tags', 'tag', 'INSERT OR UPDATE OR DELETE'],
    ['custom_fields', 'custom_field', 'INSERT OR UPDATE OR DELETE'],
    ['webhook_endpoints', 'webhook', 'INSERT OR UPDATE OR DELETE'],
    ['inbound_webhooks', 'incoming_webhook', 'INSERT OR UPDATE OR DELETE'],
    ['api_keys', 'api_key', 'INSERT OR UPDATE OR DELETE'],
    ['store_connections', 'store_connection', 'INSERT OR DELETE'],
    ['crm_connections', 'crm_connection', 'INSERT OR DELETE'],
    ['account_invitations', 'invitation', 'INSERT OR DELETE'],
    ['account_roles', 'role', 'INSERT OR UPDATE OR DELETE'],
    ['account_support_settings', 'support_settings', 'UPDATE'],
    ['accounts', 'workspace', 'UPDATE'],
    ['contacts', 'contact', 'DELETE']
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS audit_changes ON public.%I', t[1]);
    EXECUTE format(
      'CREATE TRIGGER audit_changes AFTER %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.audit_row_change(%L)',
      t[3], t[1], t[2]);
  END LOOP;
END $$;

-- Members: role changes, joins and leaves.
CREATE OR REPLACE FUNCTION public.audit_member_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_who TEXT := COALESCE(NULLIF(NEW.full_name, ''), NEW.email);
BEGIN
  IF OLD.account_id IS DISTINCT FROM NEW.account_id THEN
    IF OLD.account_id IS NOT NULL THEN
      INSERT INTO public.audit_log (account_id, actor_user_id, action, target_type, target_id, summary)
      VALUES (OLD.account_id, auth.uid(), 'member.removed', 'member', NEW.user_id::text, left(v_who, 300));
    END IF;
    IF NEW.account_id IS NOT NULL THEN
      INSERT INTO public.audit_log (account_id, actor_user_id, action, target_type, target_id, summary, details)
      VALUES (NEW.account_id, auth.uid(), 'member.joined', 'member', NEW.user_id::text, left(v_who, 300),
              jsonb_build_object('role', NEW.account_role));
    END IF;
  ELSIF OLD.account_role IS DISTINCT FROM NEW.account_role OR OLD.custom_role_id IS DISTINCT FROM NEW.custom_role_id THEN
    INSERT INTO public.audit_log (account_id, actor_user_id, action, target_type, target_id, summary, details)
    VALUES (NEW.account_id, auth.uid(), 'member.role_changed', 'member', NEW.user_id::text, left(v_who, 300),
            jsonb_build_object('from', OLD.account_role, 'to', NEW.account_role,
                               'custom_role_id', NEW.custom_role_id));
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'member audit failed: %', SQLERRM;
  RETURN NULL;
END;
$$;
ALTER FUNCTION public.audit_member_change() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.audit_member_change() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS audit_member_change ON public.profiles;
CREATE TRIGGER audit_member_change AFTER UPDATE OF account_id, account_role, custom_role_id ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.audit_member_change();

-- Sign-ins and 2FA changes (auth schema). Created only where allowed.
CREATE OR REPLACE FUNCTION public.audit_auth_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID := COALESCE(NEW.user_id, OLD.user_id);
  v_account UUID;
  v_who TEXT;
  v_action TEXT;
  v_details JSONB := '{}'::jsonb;
  v_ip TEXT;
BEGIN
  SELECT account_id, COALESCE(NULLIF(full_name, ''), email) INTO v_account, v_who FROM public.profiles WHERE user_id = v_user;
  IF v_account IS NULL THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'sessions' THEN
    v_action := 'security.signed_in';
    v_ip := host(NEW.ip);
    v_details := jsonb_build_object('user_agent', left(NEW.user_agent, 200));
  ELSIF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'verified' THEN RETURN NULL; END IF;
    v_action := 'security.2fa_removed';
  ELSIF NEW.status = 'verified' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'verified') THEN
    v_action := 'security.2fa_enabled';
  ELSE
    RETURN NULL;
  END IF;
  INSERT INTO public.audit_log (account_id, actor_user_id, action, target_type, target_id, summary, details, ip)
  VALUES (v_account, v_user, v_action, 'user', v_user::text, left(v_who, 300), v_details, v_ip);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'auth audit failed: %', SQLERRM;
  RETURN NULL;
END;
$$;
ALTER FUNCTION public.audit_auth_event() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.audit_auth_event() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  BEGIN
    DROP TRIGGER IF EXISTS telesure_audit_sign_in ON auth.sessions;
    CREATE TRIGGER telesure_audit_sign_in AFTER INSERT ON auth.sessions
      FOR EACH ROW EXECUTE FUNCTION public.audit_auth_event();
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'sign-in audit trigger not created (no permission on auth.sessions)';
  END;
  BEGIN
    DROP TRIGGER IF EXISTS telesure_audit_mfa ON auth.mfa_factors;
    CREATE TRIGGER telesure_audit_mfa AFTER INSERT OR UPDATE OF status OR DELETE ON auth.mfa_factors
      FOR EACH ROW EXECUTE FUNCTION public.audit_auth_event();
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE '2FA audit trigger not created (no permission on auth.mfa_factors)';
  END;
END $$;

-- Server-side events (exports, Telesure admin actions).
CREATE OR REPLACE FUNCTION public.write_audit(
  p_account UUID, p_actor UUID, p_action TEXT, p_target_type TEXT, p_target_id TEXT, p_summary TEXT, p_details JSONB, p_ip TEXT
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.audit_log (account_id, actor_user_id, action, target_type, target_id, summary, details, ip)
  VALUES (p_account, p_actor, left(p_action, 80), left(p_target_type, 40), left(p_target_id, 100), left(p_summary, 300),
          COALESCE(p_details, '{}'::jsonb), left(p_ip, 64));
$$;
ALTER FUNCTION public.write_audit(UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.write_audit(UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.write_audit(UUID, UUID, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) TO service_role;

-- Keep one year.
CREATE OR REPLACE FUNCTION public.prune_audit_log()
RETURNS INT
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH d AS (DELETE FROM public.audit_log WHERE created_at < NOW() - interval '365 days' RETURNING 1)
  SELECT count(*)::int FROM d;
$$;
ALTER FUNCTION public.prune_audit_log() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prune_audit_log() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_audit_log() TO service_role;

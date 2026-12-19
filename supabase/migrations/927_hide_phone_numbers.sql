-- ============================================================
-- 927: Hide customer phone numbers from agents (fork-only).
--
-- accounts.hide_phone_numbers   owner/admin switch, off by default
--                               (changes are audited by the existing
--                               accounts audit trigger as 'workspace')
-- mask_phone(text)              +9198•••••321 (first 4 + last 3 digits)
-- can_view_phone(account)       true for the service role, when the switch
--                               is off, for owners/admins, and for custom
--                               roles with contacts_phone_view
-- contacts_safe                 every contacts column; phone and
--                               phone_normalized masked per viewer. Same
--                               row rule as contacts (members only).
--
-- Enforced in the database: signed-in users lose SELECT on
-- contacts.phone / phone_normalized (and on the phone column of
-- store_orders, store_checkouts, tracked_links), so the browser can
-- only read numbers through contacts_safe. INSERT/UPDATE/DELETE are
-- unchanged. Server code uses the service role and sees full numbers.
--
-- NOTE for later migrations: a new contacts column must be granted to
-- authenticated explicitly (GRANT SELECT (col) ON contacts TO
-- authenticated) and contacts_safe recreated to include it.
-- ============================================================

ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS hide_phone_numbers BOOLEAN NOT NULL DEFAULT FALSE;

-- ---------- helpers ----------
CREATE OR REPLACE FUNCTION public.mask_phone(p_phone TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE
    WHEN p_phone IS NULL THEN NULL
    WHEN length(regexp_replace(p_phone, '\D', '', 'g')) = 0 THEN p_phone
    WHEN length(regexp_replace(p_phone, '\D', '', 'g')) < 8 THEN
      '•••' || right(regexp_replace(p_phone, '\D', '', 'g'), 2)
    ELSE
      CASE WHEN left(btrim(p_phone), 1) = '+' THEN '+' ELSE '' END
      || left(regexp_replace(p_phone, '\D', '', 'g'), 4)
      || repeat('•', length(regexp_replace(p_phone, '\D', '', 'g')) - 7)
      || right(regexp_replace(p_phone, '\D', '', 'g'), 3)
  END;
$$;
GRANT EXECUTE ON FUNCTION public.mask_phone(TEXT) TO authenticated, service_role;

-- Is this request the server (service role) rather than a signed-in user?
CREATE OR REPLACE FUNCTION public.request_is_service()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::json ->> 'role', '') = 'service_role'
      OR session_user IN ('postgres', 'supabase_admin')
      OR current_user IN ('service_role');
$$;
GRANT EXECUTE ON FUNCTION public.request_is_service() TO authenticated, service_role;

-- Can this user see full numbers in this workspace?
CREATE OR REPLACE FUNCTION public.user_can_view_phone(p_account UUID, p_user UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN NOT COALESCE((SELECT a.hide_phone_numbers FROM public.accounts a WHERE a.id = p_account), FALSE) THEN TRUE
    ELSE COALESCE((
      SELECT CASE
        WHEN p.account_role IN ('owner', 'admin') THEN TRUE
        WHEN r.id IS NOT NULL AND r.permissions ? 'contacts_phone_view' THEN COALESCE((r.permissions ->> 'contacts_phone_view')::boolean, FALSE)
        ELSE public.role_permission_default(p.account_role, 'contacts_phone_view')
      END
      FROM public.profiles p
      LEFT JOIN public.account_roles r ON r.id = p.custom_role_id AND r.account_id = p.account_id
      WHERE p.user_id = p_user AND p.account_id = p_account
    ), FALSE)
  END;
$$;
ALTER FUNCTION public.user_can_view_phone(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.user_can_view_phone(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_can_view_phone(UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.can_view_phone(p_account UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.request_is_service() OR public.user_can_view_phone(p_account, auth.uid());
$$;
ALTER FUNCTION public.can_view_phone(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.can_view_phone(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_view_phone(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.phone_for_viewer(p_account UUID, p_phone TEXT)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT CASE WHEN public.can_view_phone(p_account) THEN p_phone ELSE public.mask_phone(p_phone) END;
$$;
GRANT EXECUTE ON FUNCTION public.phone_for_viewer(UUID, TEXT) TO authenticated, service_role;

-- ---------- the safe view ----------
-- Owned by postgres (not security_invoker) so it can read the locked
-- columns; the WHERE repeats the contacts SELECT policy.
DROP VIEW IF EXISTS public.contacts_safe;
CREATE VIEW public.contacts_safe WITH (security_barrier = true) AS
SELECT
  c.id, c.user_id,
  public.phone_for_viewer(c.account_id, c.phone) AS phone,
  c.name, c.email, c.company, c.avatar_url, c.created_at, c.updated_at, c.account_id,
  CASE WHEN public.can_view_phone(c.account_id) THEN c.phone_normalized ELSE public.mask_phone(c.phone_normalized) END AS phone_normalized,
  c.wa_user_id, c.wa_parent_user_id, c.wa_username, c.referral_source, c.referral_received_at, c.first_source_link_id,
  NOT public.can_view_phone(c.account_id) AS phone_masked
FROM public.contacts c
WHERE public.request_is_service() OR public.is_account_member(c.account_id);
ALTER VIEW public.contacts_safe OWNER TO postgres;
REVOKE ALL ON public.contacts_safe FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.contacts_safe TO authenticated, service_role;

-- (The phone columns are locked in 928, after the app reads through
-- contacts_safe, so the live site never breaks between the two.)

-- ---------- functions that returned numbers ----------
-- Tag filter (Contacts page): now returns the safe row.
DROP FUNCTION IF EXISTS public.filter_contacts_by_tags(UUID[], TEXT, INTEGER, INTEGER, TEXT);
CREATE FUNCTION public.filter_contacts_by_tags(
  p_tag_ids UUID[],
  p_search TEXT DEFAULT NULL,
  p_limit INTEGER DEFAULT 25,
  p_offset INTEGER DEFAULT 0,
  p_phone_pattern TEXT DEFAULT NULL
)
RETURNS TABLE (contact public.contacts_safe, total_count BIGINT)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH matched AS (
    SELECT DISTINCT c.id, c.created_at
    FROM public.contacts_safe c
    JOIN public.contact_tags ct ON ct.contact_id = c.id
    WHERE ct.tag_id = ANY(p_tag_ids)
      AND (
        p_search IS NULL
        OR c.name ILIKE '%' || p_search || '%'
        OR c.phone ILIKE '%' || p_search || '%'
        OR c.email ILIKE '%' || p_search || '%'
      )
      AND (p_phone_pattern IS NULL OR c.phone_normalized LIKE p_phone_pattern)
  ),
  page AS (
    SELECT id, count(*) OVER () AS total_count
    FROM matched
    ORDER BY created_at DESC, id
    LIMIT p_limit OFFSET p_offset
  )
  SELECT c AS contact, page.total_count
  FROM page
  JOIN public.contacts_safe c ON c.id = page.id
  ORDER BY c.created_at DESC, c.id;
$$;
REVOKE ALL ON FUNCTION public.filter_contacts_by_tags(UUID[], TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.filter_contacts_by_tags(UUID[], TEXT, INTEGER, INTEGER, TEXT) TO authenticated, service_role;

-- Dashboard: mask the contact numbers it returns.
DO $$
DECLARE
  def TEXT := pg_get_functiondef('public.dashboard_overview(integer, text)'::regprocedure);
BEGIN
  IF position('phone_for_viewer' IN def) = 0 THEN
    def := replace(def, 'ct.phone AS contact_phone', 'public.phone_for_viewer(v_account, ct.phone) AS contact_phone');
    def := replace(def, '''contactPhone'', ct.phone', '''contactPhone'', public.phone_for_viewer(v_account, ct.phone)');
    EXECUTE def;
  END IF;
END $$;

-- Assignment notification: no full number for someone who can't see it.
DO $$
DECLARE
  def TEXT := pg_get_functiondef('public.notify_conversation_assigned()'::regprocedure);
BEGIN
  IF position('user_can_view_phone' IN def) = 0 THEN
    def := replace(def,
      'SELECT COALESCE(NULLIF(name, ''''), phone) INTO v_contact_name',
      'SELECT COALESCE(NULLIF(name, ''''), CASE WHEN public.user_can_view_phone(NEW.account_id, NEW.assigned_agent_id) THEN phone ELSE public.mask_phone(phone) END) INTO v_contact_name');
    EXECUTE def;
  END IF;
END $$;

-- Find contacts by a full number (duplicate checks and number search for
-- people who see masked numbers). Needs at least 8 digits so it can't be
-- used to guess numbers digit by digit.
CREATE OR REPLACE FUNCTION public.contact_ids_by_phone(p_account UUID, p_phone TEXT)
RETURNS SETOF UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT c.id
  FROM public.contacts c
  WHERE c.account_id = p_account
    AND public.is_account_member(p_account)
    AND length(regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g')) >= 8
    AND (c.phone_normalized = regexp_replace(p_phone, '\D', '', 'g')
         OR c.phone_normalized LIKE '%' || regexp_replace(p_phone, '\D', '', 'g'))
  LIMIT 20;
$$;
ALTER FUNCTION public.contact_ids_by_phone(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.contact_ids_by_phone(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.contact_ids_by_phone(UUID, TEXT) TO authenticated, service_role;

-- Batch version for CSV broadcasts: exact matches on the normalized
-- number only (keys are the digits-only form the app already uses).
CREATE OR REPLACE FUNCTION public.contacts_by_phones(p_account UUID, p_phones TEXT[])
RETURNS TABLE (phone_key TEXT, contact_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT c.phone_normalized, c.id
  FROM public.contacts c
  WHERE c.account_id = p_account
    AND public.is_account_member(p_account)
    AND cardinality(p_phones) <= 5000
    AND c.phone_normalized = ANY (p_phones)
    AND length(c.phone_normalized) >= 8;
$$;
ALTER FUNCTION public.contacts_by_phones(UUID, TEXT[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.contacts_by_phones(UUID, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.contacts_by_phones(UUID, TEXT[]) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

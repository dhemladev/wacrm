-- ============================================================
-- 928: Lock customer phone columns for signed-in users (fork-only).
--
-- Second half of 927 (hide customer numbers). Applied after the app
-- reads contacts through contacts_safe. Signed-in users keep SELECT on
-- every other column; INSERT/UPDATE/DELETE are unchanged; the service
-- role is unaffected.
--
-- NOTE for later migrations: a new column on these tables must be
-- granted to authenticated explicitly (GRANT SELECT (col) ON ... TO
-- authenticated), and contacts_safe recreated to include it.
-- ============================================================

-- Service-role check by token only (927 also trusted the postgres login,
-- which made SQL-console sessions look like the server).
CREATE OR REPLACE FUNCTION public.request_is_service()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = public
AS $fn$
  SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::json ->> 'role', '') = 'service_role'
      OR current_user = 'service_role';
$fn$;

DO $$
DECLARE
  t TEXT;
  cols TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['contacts', 'store_orders', 'store_checkouts', 'tracked_links'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    SELECT string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) INTO cols
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = t AND column_name NOT IN ('phone', 'phone_normalized');
    EXECUTE format('REVOKE SELECT ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT (%s) ON public.%I TO authenticated', cols, t);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

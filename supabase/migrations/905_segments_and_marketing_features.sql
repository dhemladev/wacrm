-- ============================================================
-- 905: saved audience segments + R2 marketing plan features
-- (fork-only migration)
--
--   plans.features   gains three keys: retargeting, click_tracking,
--                    carousel. Off on the Starter plan, on for every
--                    other plan; editable in /admin/plans.
--   contact_segments a saved broadcast audience (the same JSON the
--                    broadcast wizard uses: tags, custom field, past
--                    broadcast, CSV, country, excluded tags). Segments
--                    are re-evaluated whenever they are used, so a
--                    "read but didn't reply" segment stays current.
--
-- Members with the agent role or above (the same people who can
-- create broadcasts) manage segments. Creating or editing a segment
-- needs the plan's `retargeting` feature.
-- ============================================================

UPDATE public.plans
SET features = features || jsonb_build_object(
  'retargeting', code <> 'starter',
  'click_tracking', code <> 'starter',
  'carousel', code <> 'starter')
WHERE NOT (features ? 'retargeting');

CREATE TABLE IF NOT EXISTS public.contact_segments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name        TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  audience    JSONB NOT NULL CHECK (jsonb_typeof(audience) = 'object' AND audience ? 'type'),
  created_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS contact_segments_account_name
  ON public.contact_segments(account_id, lower(btrim(name)));

ALTER TABLE public.contact_segments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.contact_segments FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.contact_segments TO authenticated;
GRANT ALL ON TABLE public.contact_segments TO service_role;

DROP POLICY IF EXISTS contact_segments_select ON public.contact_segments;
CREATE POLICY contact_segments_select ON public.contact_segments FOR SELECT
  USING (is_account_member(account_id));
DROP POLICY IF EXISTS contact_segments_insert ON public.contact_segments;
CREATE POLICY contact_segments_insert ON public.contact_segments FOR INSERT
  WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS contact_segments_update ON public.contact_segments;
CREATE POLICY contact_segments_update ON public.contact_segments FOR UPDATE
  USING (is_account_member(account_id, 'agent'))
  WITH CHECK (is_account_member(account_id, 'agent'));
DROP POLICY IF EXISTS contact_segments_delete ON public.contact_segments;
CREATE POLICY contact_segments_delete ON public.contact_segments FOR DELETE
  USING (is_account_member(account_id, 'agent'));

CREATE OR REPLACE FUNCTION public.enforce_plan_segments()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.account_has_feature(NEW.account_id, 'retargeting') THEN
    PERFORM public.raise_plan_error('Saved segments and retargeting', NEW.account_id);
  END IF;
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.enforce_plan_segments() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_plan_segments() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_plan ON public.contact_segments;
CREATE TRIGGER enforce_plan BEFORE INSERT OR UPDATE ON public.contact_segments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_plan_segments();

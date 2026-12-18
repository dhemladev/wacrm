-- ============================================================
-- 919: Teams and smart routing (fork-only)
--
-- teams                 Sales / Support ...: routing rule (least busy,
--                       round robin or manual), online-only, per-agent cap.
-- team_members          who is in a team, with optional working hours.
-- conversations.team_id the team a chat belongs to.
-- default teams         per WhatsApp number and per workspace: new chats
--                       go to that team.
-- RLS                   an agent limited to their own chats sees their
--                       teams' unassigned chats (not other teams').
-- plans.features.teams  off on Starter, on for Growth and Enterprise.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.teams (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name                TEXT NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  routing             TEXT NOT NULL DEFAULT 'least_busy' CHECK (routing IN ('least_busy', 'round_robin', 'manual')),
  only_online         BOOLEAN NOT NULL DEFAULT TRUE,
  max_open_per_agent  INTEGER CHECK (max_open_per_agent IS NULL OR max_open_per_agent BETWEEN 1 AND 500),
  rr_cursor           UUID,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS teams_name ON public.teams(account_id, lower(name));

CREATE TABLE IF NOT EXISTS public.team_members (
  team_id     UUID NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id  UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  weekly      JSONB CHECK (weekly IS NULL OR jsonb_typeof(weekly) = 'object'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS team_members_user ON public.team_members(user_id);

-- Members must belong to the team's workspace.
CREATE OR REPLACE FUNCTION public.check_team_member()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  SELECT account_id INTO NEW.account_id FROM public.teams WHERE id = NEW.team_id;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = NEW.user_id AND account_id = NEW.account_id) THEN
    RAISE EXCEPTION 'That person is not a member of this workspace' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.check_team_member() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.check_team_member() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS check_team_member ON public.team_members;
CREATE TRIGGER check_team_member BEFORE INSERT OR UPDATE ON public.team_members
  FOR EACH ROW EXECUTE FUNCTION public.check_team_member();

-- Leaving a workspace removes the person from its teams.
CREATE OR REPLACE FUNCTION public.drop_team_memberships()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.account_id IS NOT NULL AND OLD.account_id IS DISTINCT FROM NEW.account_id THEN
    DELETE FROM public.team_members WHERE user_id = NEW.user_id AND account_id = OLD.account_id;
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION public.drop_team_memberships() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.drop_team_memberships() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS drop_team_memberships ON public.profiles;
CREATE TRIGGER drop_team_memberships AFTER UPDATE OF account_id ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.drop_team_memberships();

ALTER TABLE public.conversations ADD COLUMN IF NOT EXISTS team_id UUID REFERENCES public.teams(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS conversations_team_queue
  ON public.conversations(account_id, team_id) WHERE assigned_agent_id IS NULL AND team_id IS NOT NULL;
ALTER TABLE public.whatsapp_config ADD COLUMN IF NOT EXISTS default_team_id UUID REFERENCES public.teams(id) ON DELETE SET NULL;
ALTER TABLE public.accounts ADD COLUMN IF NOT EXISTS default_team_id UUID REFERENCES public.teams(id) ON DELETE SET NULL;

-- RLS
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.teams, public.team_members FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.teams, public.team_members TO authenticated;
GRANT ALL ON TABLE public.teams, public.team_members TO service_role;
DROP POLICY IF EXISTS teams_select ON public.teams;
CREATE POLICY teams_select ON public.teams FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS teams_write ON public.teams;
CREATE POLICY teams_write ON public.teams FOR ALL
  USING (is_account_member(account_id, 'admin')) WITH CHECK (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS team_members_select ON public.team_members;
CREATE POLICY team_members_select ON public.team_members FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS team_members_write ON public.team_members;
CREATE POLICY team_members_write ON public.team_members FOR ALL
  USING (is_account_member(account_id, 'admin')) WITH CHECK (is_account_member(account_id, 'admin'));

CREATE OR REPLACE FUNCTION public.is_team_member(p_team UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.team_members WHERE team_id = p_team AND user_id = auth.uid());
$$;
ALTER FUNCTION public.is_team_member(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_team_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_team_member(UUID) TO authenticated, service_role;

-- Only-my-chats agents: their own chats, plus unassigned chats that are
-- either in no team or in one of their teams.
DROP POLICY IF EXISTS conversations_select ON public.conversations;
CREATE POLICY conversations_select ON public.conversations FOR SELECT USING (
  is_account_member(account_id)
  AND (
    assigned_agent_id = auth.uid()
    OR has_permission(account_id, 'chats_all')
    OR (assigned_agent_id IS NULL AND (team_id IS NULL OR is_team_member(team_id)))
  )
);
DROP POLICY IF EXISTS conversations_update ON public.conversations;
CREATE POLICY conversations_update ON public.conversations FOR UPDATE USING (
  is_account_member(account_id, 'agent')
  AND (
    assigned_agent_id = auth.uid()
    OR has_permission(account_id, 'chats_all')
    OR (assigned_agent_id IS NULL AND (team_id IS NULL OR is_team_member(team_id)))
  )
)
WITH CHECK (is_account_member(account_id, 'agent'));

-- Audit
DO $$
BEGIN
  DROP TRIGGER IF EXISTS audit_changes ON public.teams;
  CREATE TRIGGER audit_changes AFTER INSERT OR UPDATE OR DELETE ON public.teams
    FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('team');
  DROP TRIGGER IF EXISTS audit_changes ON public.team_members;
  CREATE TRIGGER audit_changes AFTER INSERT OR DELETE ON public.team_members
    FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('team_member');
END $$;

-- Plan feature
UPDATE public.plans
SET features = features || jsonb_build_object('teams', code <> 'starter')
WHERE NOT (features ? 'teams');

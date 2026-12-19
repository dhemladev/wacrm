-- ============================================================
-- 921: AI agent upgrade: knowledge sources and actions (fork-only)
--
-- ai_knowledge_sources   a website (crawled, up to 50 pages) or a PDF;
--                        each page/PDF becomes an ai_knowledge_documents
--                        row (source_id) so retrieval is unchanged.
-- ai_configs.actions     built-in actions the AI may use, and the tags /
--                        stages it may set.
-- ai_actions             custom webhook actions (signed POST to the
--                        client's URL; secret encrypted by the app).
-- ai_action_runs         every action the AI ran, for the chat and logs.
-- plans.features.ai_actions   off on Starter, on for Growth and Enterprise.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.ai_knowledge_sources (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('website', 'pdf')),
  url              TEXT,
  file_name        TEXT,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'crawling', 'ready', 'failed')),
  pages            INTEGER NOT NULL DEFAULT 0,
  auto_recrawl     BOOLEAN NOT NULL DEFAULT FALSE,
  last_crawled_at  TIMESTAMPTZ,
  error            TEXT,
  created_by       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((kind = 'website' AND url IS NOT NULL) OR (kind = 'pdf' AND file_name IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS ai_knowledge_sources_account ON public.ai_knowledge_sources(account_id);

ALTER TABLE public.ai_knowledge_documents
  ADD COLUMN IF NOT EXISTS source_id UUID REFERENCES public.ai_knowledge_sources(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS source_url TEXT;
CREATE INDEX IF NOT EXISTS ai_knowledge_documents_source ON public.ai_knowledge_documents(source_id) WHERE source_id IS NOT NULL;

ALTER TABLE public.ai_configs ADD COLUMN IF NOT EXISTS actions JSONB NOT NULL DEFAULT '{}'::jsonb
  CHECK (jsonb_typeof(actions) = 'object');

CREATE TABLE IF NOT EXISTS public.ai_actions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name              TEXT NOT NULL CHECK (name ~ '^[a-z][a-z0-9_]{1,39}$'),
  description       TEXT NOT NULL CHECK (length(description) BETWEEN 5 AND 500),
  params            JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(params) = 'array'),
  url               TEXT NOT NULL CHECK (url ~ '^https://'),
  secret_encrypted  TEXT NOT NULL,
  enabled           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_actions_name ON public.ai_actions(account_id, name);

CREATE TABLE IF NOT EXISTS public.ai_action_runs (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id  UUID REFERENCES public.conversations(id) ON DELETE CASCADE,
  action           TEXT NOT NULL,
  input            JSONB NOT NULL DEFAULT '{}'::jsonb,
  ok               BOOLEAN NOT NULL,
  summary          TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ai_action_runs_conversation ON public.ai_action_runs(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_action_runs_account ON public.ai_action_runs(account_id, created_at DESC);

-- RLS: members read sources and runs; sources/actions are written by the
-- server after an admin check; the webhook secret never leaves the server.
ALTER TABLE public.ai_knowledge_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_action_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ai_knowledge_sources, public.ai_actions, public.ai_action_runs FROM anon, authenticated;
GRANT SELECT ON TABLE public.ai_knowledge_sources, public.ai_action_runs TO authenticated;
GRANT SELECT (id, account_id, name, description, params, url, enabled, created_at, updated_at) ON public.ai_actions TO authenticated;
GRANT ALL ON TABLE public.ai_knowledge_sources, public.ai_actions, public.ai_action_runs TO service_role;

DROP POLICY IF EXISTS ai_knowledge_sources_select ON public.ai_knowledge_sources;
CREATE POLICY ai_knowledge_sources_select ON public.ai_knowledge_sources FOR SELECT USING (is_account_member(account_id));
DROP POLICY IF EXISTS ai_actions_select ON public.ai_actions;
CREATE POLICY ai_actions_select ON public.ai_actions FOR SELECT USING (is_account_member(account_id, 'admin'));
DROP POLICY IF EXISTS ai_action_runs_select ON public.ai_action_runs;
CREATE POLICY ai_action_runs_select ON public.ai_action_runs FOR SELECT USING (
  is_account_member(account_id)
  AND (conversation_id IS NULL OR EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = conversation_id))
);

-- Audit
DO $$
BEGIN
  DROP TRIGGER IF EXISTS audit_changes ON public.ai_knowledge_sources;
  CREATE TRIGGER audit_changes AFTER INSERT OR DELETE ON public.ai_knowledge_sources
    FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('ai_knowledge_source');
  DROP TRIGGER IF EXISTS audit_changes ON public.ai_actions;
  CREATE TRIGGER audit_changes AFTER INSERT OR UPDATE OR DELETE ON public.ai_actions
    FOR EACH ROW EXECUTE FUNCTION public.audit_row_change('ai_action');
END $$;

-- Keep 180 days of action runs (called by the cron).
CREATE OR REPLACE FUNCTION public.prune_ai_action_runs()
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM public.ai_action_runs WHERE created_at < NOW() - interval '180 days';
$$;
ALTER FUNCTION public.prune_ai_action_runs() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prune_ai_action_runs() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_ai_action_runs() TO service_role;

UPDATE public.plans
SET features = features || jsonb_build_object('ai_actions', code <> 'starter')
WHERE NOT (features ? 'ai_actions');

'use client';

import { useCallback, useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';

export interface TeamSummary {
  id: string;
  name: string;
  routing: 'least_busy' | 'round_robin' | 'manual';
}

/** Telesure R6: the workspace's teams (RLS: any member can read). */
export function useTeams(): { teams: TeamSummary[]; loading: boolean; reload: () => Promise<void> } {
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    const { data } = await createClient().from('teams').select('id, name, routing').order('name');
    setTeams((data as TeamSummary[] | null) ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const { data } = await createClient().from('teams').select('id, name, routing').order('name');
      if (!alive) return;
      setTeams((data as TeamSummary[] | null) ?? []);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, []);

  return { teams, loading, reload };
}

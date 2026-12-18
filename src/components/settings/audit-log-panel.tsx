'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Download, Loader2, Lock } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { SettingsPanelHead } from './settings-panel-head';

interface Entry {
  id: number;
  created_at: string;
  actor_user_id: string | null;
  actor_label: string | null;
  action: string;
  target_type: string | null;
  summary: string | null;
  details: { changed?: string[] } | null;
  ip: string | null;
}

const PAGE = 100;

/** Plain words for "automation.updated" style actions. */
export function describeAction(action: string): string {
  const [entity, verb] = action.split('.');
  const what = (entity ?? '').replace(/_/g, ' ');
  return verb ? `${what} ${verb.replace(/_/g, ' ')}` : what;
}

/** Telesure R5: who changed what (owners and admins). */
export function AuditLogPanel() {
  const t = useTranslations('Settings.audit');
  const { accountId, canManageMembers } = useAuth();
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const [filter, setFilter] = useState('');
  const [person, setPerson] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const fetchPage = useCallback(
    async (before: number | null) => {
      if (!accountId) return [];
      let q = createClient()
        .from('audit_log')
        .select('id, created_at, actor_user_id, actor_label, action, target_type, summary, details, ip')
        .eq('account_id', accountId)
        .order('id', { ascending: false })
        .limit(PAGE);
      if (before !== null) q = q.lt('id', before);
      if (person) q = q.eq('actor_user_id', person);
      if (filter.trim()) q = q.ilike('action', `%${filter.trim().replace(/[%_]/g, '')}%`);
      const { data } = await q;
      return (data as Entry[] | null) ?? [];
    },
    [accountId, filter, person],
  );

  useEffect(() => {
    if (!canManageMembers || !accountId) return;
    let alive = true;
    const timer = window.setTimeout(async () => {
      const page = await fetchPage(null);
      if (!alive) return;
      setRows(page);
      setHasMore(page.length === PAGE);
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [fetchPage, canManageMembers, accountId]);

  useEffect(() => {
    if (!accountId || !canManageMembers) return;
    let alive = true;
    createClient()
      .from('profiles')
      .select('user_id, full_name, email')
      .eq('account_id', accountId)
      .then(({ data }) => {
        if (!alive) return;
        setNames(new Map(((data ?? []) as { user_id: string; full_name: string | null; email: string | null }[]).map((p) => [p.user_id, p.full_name || p.email || p.user_id])));
      });
    return () => {
      alive = false;
    };
  }, [accountId, canManageMembers]);

  async function more() {
    if (!rows || rows.length === 0) return;
    setLoadingMore(true);
    const page = await fetchPage(rows[rows.length - 1].id);
    setRows([...rows, ...page]);
    setHasMore(page.length === PAGE);
    setLoadingMore(false);
  }

  return (
    <section className="max-w-4xl animate-in fade-in-50 duration-200">
      <SettingsPanelHead title={t('title')} description={t('description')} />
      {!canManageMembers ? (
        <Card>
          <CardContent className="flex items-center gap-3 py-6 text-sm text-muted-foreground">
            <Lock className="size-4" />
            {t('adminsOnly')}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="space-y-3 p-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('filterPlaceholder')} className="h-8 max-w-xs" />
              <select
                value={person}
                onChange={(e) => setPerson(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2"
                aria-label={t('person')}
              >
                <option value="">{t('everyone')}</option>
                {[...names.entries()].map(([id, n]) => (
                  <option key={id} value={id}>
                    {n}
                  </option>
                ))}
              </select>
              <a href="/api/audit/export" className="ml-auto">
                <Button size="sm" variant="outline">
                  <Download className="size-4" />
                  {t('export')}
                </Button>
              </a>
            </div>
            {rows === null ? (
              <Loader2 className="size-4 animate-spin text-muted-foreground" />
            ) : rows.length === 0 ? (
              <p className="text-muted-foreground">{t('empty')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground">
                      <th className="py-1 pr-3 font-normal">{t('when')}</th>
                      <th className="py-1 pr-3 font-normal">{t('who')}</th>
                      <th className="py-1 pr-3 font-normal">{t('what')}</th>
                      <th className="py-1 font-normal">{t('item')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} className="border-t border-border align-top">
                        <td className="whitespace-nowrap py-1.5 pr-3 text-xs text-muted-foreground">{new Date(r.created_at).toLocaleString()}</td>
                        <td className="py-1.5 pr-3">{r.actor_user_id ? names.get(r.actor_user_id) ?? t('formerMember') : r.actor_label ?? t('system')}</td>
                        <td className="py-1.5 pr-3 capitalize">{describeAction(r.action)}</td>
                        <td className="py-1.5">
                          <span className="text-foreground">{r.summary}</span>
                          {r.details?.changed?.length ? (
                            <span className="block text-xs text-muted-foreground">{t('changed', { fields: r.details.changed.join(', ') })}</span>
                          ) : null}
                          {r.ip && <span className="block text-xs text-muted-foreground">IP {r.ip}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {hasMore && (
              <Button size="sm" variant="ghost" onClick={() => void more()} disabled={loadingMore}>
                {loadingMore && <Loader2 className="size-4 animate-spin" />}
                {t('more')}
              </Button>
            )}
            <p className="text-xs text-muted-foreground">{t('retention')}</p>
          </CardContent>
        </Card>
      )}
    </section>
  );
}

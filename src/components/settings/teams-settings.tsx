'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Loader2, Network, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DAYS, type Day } from '@/lib/support/hours';

type Routing = 'least_busy' | 'round_robin' | 'manual';
type Weekly = Partial<Record<Day, { open: string; close: string }[]>>;

interface Member {
  user_id: string;
  weekly: Weekly | null;
}
interface Team {
  id: string;
  name: string;
  routing: Routing;
  only_online: boolean;
  max_open_per_agent: number | null;
  members: Member[];
}
interface Person {
  user_id: string;
  full_name: string | null;
  account_role: string;
}
interface NumberRow {
  id: string;
  label: string | null;
  display_phone: string | null;
  phone_number_id: string;
  is_default: boolean;
  default_team_id: string | null;
}
interface Data {
  enabled: boolean;
  can_edit: boolean;
  teams: Team[];
  people: Person[];
  numbers: NumberRow[];
  default_team_id: string | null;
}

const SELECT = 'rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground';
const blank = (): Omit<Team, 'id'> => ({ name: '', routing: 'least_busy', only_online: true, max_open_per_agent: null, members: [] });

/** Same hours on the chosen days, which is what the editor offers. */
function summariseWeekly(w: Weekly | null): { days: Day[]; open: string; close: string } {
  const days = DAYS.filter((d) => (w?.[d]?.length ?? 0) > 0);
  const first = days.length ? w![days[0]]![0] : { open: '09:00', close: '18:00' };
  return { days, open: first.open, close: first.close };
}
function buildWeekly(days: Day[], open: string, close: string): Weekly | null {
  if (days.length === 0) return null;
  return Object.fromEntries(days.map((d) => [d, [{ open, close }]])) as Weekly;
}

/** Telesure R6: Settings → Teams & routing. */
export function TeamsSettings() {
  const t = useTranslations('Settings.teams');
  const [data, setData] = useState<Data | null>(null);
  const [editing, setEditing] = useState<(Omit<Team, 'id'> & { id?: string }) | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/teams', { cache: 'no-store' });
    if (res.ok) setData(await res.json());
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await fetch('/api/teams', { cache: 'no-store' });
      if (alive && res.ok) setData(await res.json());
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function save() {
    if (!editing) return;
    setSaving(true);
    const res = await fetch(editing.id ? `/api/teams/${editing.id}` : '/api/teams', {
      method: editing.id ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(editing),
    });
    const body = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      toast.error(body.error || t('saveFailed'));
      return;
    }
    toast.success(t('saved'));
    setEditing(null);
    await load();
  }

  async function remove(team: Team) {
    if (!window.confirm(t('confirmDelete', { name: team.name }))) return;
    const res = await fetch(`/api/teams/${team.id}`, { method: 'DELETE' });
    if (!res.ok) {
      toast.error(t('saveFailed'));
      return;
    }
    await load();
  }

  async function saveDefaults(patch: { default_team_id?: string | null; numbers?: Record<string, string | null> }) {
    if (!data) return;
    const res = await fetch('/api/teams/defaults', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ default_team_id: data.default_team_id, ...patch }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      toast.error(body.error || t('saveFailed'));
    } else toast.success(t('saved'));
    await load();
  }

  if (!data) {
    return <Loader2 className="size-5 animate-spin text-muted-foreground" />;
  }

  const nameOf = (id: string) => data.people.find((p) => p.user_id === id)?.full_name || t('unknownPerson');

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <Network className="size-4 text-primary" />
            {t('title')}
          </CardTitle>
          <CardDescription>{t('description')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {!data.enabled && <p className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-amber-300">{t('notInPlan')}</p>}
          {data.enabled && !data.can_edit && <p className="text-muted-foreground">{t('adminsOnly')}</p>}

          {data.teams.length === 0 && <p className="text-muted-foreground">{t('empty')}</p>}
          {data.teams.map((team) => (
            <div key={team.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3">
              <div className="min-w-0">
                <p className="font-medium text-foreground">{team.name}</p>
                <p className="text-xs text-muted-foreground">
                  {t(`routing.${team.routing}`)}
                  {team.only_online ? ` · ${t('onlineOnlyShort')}` : ''}
                  {team.max_open_per_agent ? ` · ${t('capShort', { count: team.max_open_per_agent })}` : ''}
                  {' · '}
                  {team.members.length > 0 ? team.members.map((m) => nameOf(m.user_id)).join(', ') : t('noMembers')}
                </p>
              </div>
              {data.can_edit && data.enabled && (
                <div className="flex gap-1">
                  <Button variant="outline" size="sm" onClick={() => setEditing({ ...team })}>
                    {t('edit')}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => void remove(team)} aria-label={t('delete')}>
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              )}
            </div>
          ))}

          {data.can_edit && data.enabled && !editing && (
            <Button size="sm" onClick={() => setEditing(blank())}>
              <Plus className="size-4" />
              {t('add')}
            </Button>
          )}

          {editing && (
            <div className="space-y-3 rounded-md border border-primary/40 p-3">
              <Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder={t('namePlaceholder')} maxLength={60} />
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2">
                  <span className="text-muted-foreground">{t('routingLabel')}</span>
                  <select value={editing.routing} onChange={(e) => setEditing({ ...editing, routing: e.target.value as Routing })} className={SELECT}>
                    {(['least_busy', 'round_robin', 'manual'] as Routing[]).map((r) => (
                      <option key={r} value={r}>
                        {t(`routing.${r}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={editing.only_online} onChange={(e) => setEditing({ ...editing, only_online: e.target.checked })} />
                  {t('onlineOnly')}
                </label>
                <label className="flex items-center gap-2">
                  <span className="text-muted-foreground">{t('capLabel')}</span>
                  <Input
                    type="number"
                    min={1}
                    max={500}
                    value={editing.max_open_per_agent ?? ''}
                    onChange={(e) => setEditing({ ...editing, max_open_per_agent: e.target.value ? Number(e.target.value) : null })}
                    placeholder={t('capNone')}
                    className="w-24"
                  />
                </label>
              </div>
              <p className="text-xs text-muted-foreground">{t(`routingHelp.${editing.routing}`)}</p>

              <div className="space-y-2">
                <p className="font-medium text-foreground">{t('members')}</p>
                {data.people.map((p) => {
                  const member = editing.members.find((m) => m.user_id === p.user_id);
                  const hours = summariseWeekly(member?.weekly ?? null);
                  const setMember = (next: Member | null) =>
                    setEditing({
                      ...editing,
                      members: next
                        ? [...editing.members.filter((m) => m.user_id !== p.user_id), next]
                        : editing.members.filter((m) => m.user_id !== p.user_id),
                    });
                  return (
                    <div key={p.user_id} className="space-y-1">
                      <label className="flex items-center gap-2">
                        <input type="checkbox" checked={Boolean(member)} onChange={(e) => setMember(e.target.checked ? { user_id: p.user_id, weekly: null } : null)} />
                        {p.full_name || t('unknownPerson')}
                      </label>
                      {member && (
                        <div className="ml-6 flex flex-wrap items-center gap-1 text-xs">
                          <span className="text-muted-foreground">{t('hours')}</span>
                          {DAYS.map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() => {
                                const days = hours.days.includes(d) ? hours.days.filter((x) => x !== d) : [...hours.days, d];
                                setMember({ ...member, weekly: buildWeekly(days, hours.open, hours.close) });
                              }}
                              className={`rounded px-1.5 py-0.5 ${hours.days.includes(d) ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}
                            >
                              {t(`days.${d}`)}
                            </button>
                          ))}
                          {hours.days.length > 0 ? (
                            <>
                              <Input type="time" value={hours.open} onChange={(e) => setMember({ ...member, weekly: buildWeekly(hours.days, e.target.value, hours.close) })} className="h-7 w-28" />
                              <span>–</span>
                              <Input type="time" value={hours.close} onChange={(e) => setMember({ ...member, weekly: buildWeekly(hours.days, hours.open, e.target.value) })} className="h-7 w-28" />
                            </>
                          ) : (
                            <span className="text-muted-foreground">{t('anyTime')}</span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex gap-2">
                <Button onClick={() => void save()} disabled={saving || !editing.name.trim()}>
                  {saving && <Loader2 className="size-4 animate-spin" />}
                  {t('save')}
                </Button>
                <Button variant="ghost" onClick={() => setEditing(null)}>
                  {t('cancel')}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {data.enabled && data.teams.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('defaultsTitle')}</CardTitle>
            <CardDescription>{t('defaultsDescription')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <label className="flex flex-wrap items-center gap-2">
              <span className="min-w-44 text-muted-foreground">{t('workspaceDefault')}</span>
              <select
                value={data.default_team_id ?? ''}
                disabled={!data.can_edit}
                onChange={(e) => void saveDefaults({ default_team_id: e.target.value || null })}
                className={SELECT}
              >
                <option value="">{t('noTeam')}</option>
                {data.teams.map((tm) => (
                  <option key={tm.id} value={tm.id}>
                    {tm.name}
                  </option>
                ))}
              </select>
            </label>
            {data.numbers.length > 1 &&
              data.numbers.map((n) => (
                <label key={n.id} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-44 text-muted-foreground">{n.label || n.display_phone || n.phone_number_id}</span>
                  <select
                    value={n.default_team_id ?? ''}
                    disabled={!data.can_edit}
                    onChange={(e) => void saveDefaults({ numbers: { [n.id]: e.target.value || null } })}
                    className={SELECT}
                  >
                    <option value="">{t('useWorkspaceDefault')}</option>
                    {data.teams.map((tm) => (
                      <option key={tm.id} value={tm.id}>
                        {tm.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

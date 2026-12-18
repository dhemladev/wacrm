'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Download, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { BarChart } from '@/components/tremor/bar-chart';
import { useWhatsAppNumbers } from '@/hooks/use-whatsapp-numbers';
import { useTeams } from '@/hooks/use-teams';
import { formatSeconds } from '@/lib/reports/range';
import { cn } from '@/lib/utils';

type Tab = 'conversations' | 'agents' | 'broadcasts' | 'teams';
type Stats = { count: number; median_s: number | null; p90_s: number | null };

interface ConvData {
  totals: { started: number; closed: number; open_now: number; messages_in: number; messages_out: number; messages_bot: number; unanswered: number };
  first_reply: Stats;
  resolution: Stats;
  daily: { day: string; started: number; closed: number; messages_in: number }[];
  heatmap: { dow: number; hour: number; count: number }[];
  by_number: { id: string | null; count: number }[];
  by_team: { id: string | null; count: number }[];
  by_tag: { id: string; name: string; count: number }[];
}
interface AgentRow {
  user_id: string;
  name: string;
  chats: number;
  messages: number;
  first_reply: Stats;
  closed: number;
  open_now: number;
  csat_count: number;
  csat_happy: number;
  online_seconds: number;
}
interface BroadcastRow {
  id: string;
  name: string;
  template_name: string;
  created_at: string;
  total: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  failed: number;
  clicked: number;
  charged_paise: number | null;
  estimated_paise: number | null;
}
interface TeamRow {
  id: string;
  name: string;
  routing: string;
  members: number;
  queue_now: number;
  open_now: number;
  started: number;
  closed: number;
  wait: Stats;
}

const TABS: Tab[] = ['conversations', 'agents', 'broadcasts', 'teams'];
const SELECT = 'h-8 rounded-md border border-border bg-muted px-2 text-sm text-foreground';
const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : '–');
const inr = (p: number | null) => (p === null ? '–' : `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

function Tile({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold text-foreground">{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Heatmap({ cells, t }: { cells: ConvData['heatmap']; t: ReturnType<typeof useTranslations> }) {
  const max = Math.max(1, ...cells.map((c) => c.count));
  const get = (d: number, h: number) => cells.find((c) => c.dow === d && c.hour === h)?.count ?? 0;
  return (
    <div className="overflow-x-auto">
      <table className="text-[10px] text-muted-foreground">
        <thead>
          <tr>
            <th />
            {Array.from({ length: 24 }, (_, h) => (
              <th key={h} className="w-5 font-normal">
                {h % 3 === 0 ? h : ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[1, 2, 3, 4, 5, 6, 0].map((d) => (
            <tr key={d}>
              <td className="pr-2">{t(`dow.${d}`)}</td>
              {Array.from({ length: 24 }, (_, h) => {
                const n = get(d, h);
                return (
                  <td key={h} title={`${n}`}>
                    <div className="m-px h-4 w-4 rounded-sm bg-primary" style={{ opacity: n === 0 ? 0.06 : 0.15 + (0.85 * n) / max }} />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Table({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted-foreground">
            {head.map((h) => (
              <th key={h} className="px-2 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-border/50">
              {r.map((c, j) => (
                <td key={j} className={cn('px-2 py-2', j === 0 ? 'text-foreground' : 'text-muted-foreground')}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Telesure R6: Reports. */
export default function ReportsPage() {
  const t = useTranslations('Reports');
  const [tab, setTab] = useState<Tab>('conversations');
  const [range, setRange] = useState('30d');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [number, setNumber] = useState('');
  const [team, setTeam] = useState('');
  const [state, setState] = useState<{ key: string; data: unknown; full: boolean; error: string | null } | null>(null);
  const { numbers } = useWhatsAppNumbers();
  const { teams } = useTeams();

  const query = useMemo(() => {
    const p = new URLSearchParams({ tab, range });
    if (range === 'custom' && from && to) {
      p.set('from', from);
      p.set('to', to);
    }
    if (number) p.set('number', number);
    if (team) p.set('team', team);
    return p.toString();
  }, [tab, range, from, to, number, team]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await fetch(`/api/reports?${query}`, { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!alive) return;
      if (!res.ok) {
        setState({ key: query, data: null, full: false, error: body.error || t('loadFailed') });
        if (body.own_only) setTab('agents');
        return;
      }
      setState({ key: query, data: body.data, full: body.full, error: null });
    })();
    return () => {
      alive = false;
    };
  }, [query, t]);

  const loading = !state || state.key !== query;
  const teamName = (id: string | null) => (id ? teams.find((x) => x.id === id)?.name ?? t('unknown') : t('noTeam'));
  const numberName = (id: string | null) => {
    const n = numbers.find((x) => x.id === id);
    return n ? n.label || n.display_phone || n.phone_number_id : t('unknown');
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('title')}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t('description')}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => window.open(`/api/reports/export?${query}`, '_blank')}>
          <Download className="size-4" />
          {t('export')}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md border border-border p-0.5">
          {TABS.map((x) => (
            <button
              key={x}
              type="button"
              onClick={() => setTab(x)}
              className={cn('rounded px-3 py-1 text-sm', tab === x ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground')}
            >
              {t(`tabs.${x}`)}
            </button>
          ))}
        </div>
        <select value={range} onChange={(e) => setRange(e.target.value)} className={SELECT} aria-label={t('range')}>
          {['7d', '30d', '90d', 'custom'].map((r) => (
            <option key={r} value={r}>
              {t(`ranges.${r}`)}
            </option>
          ))}
        </select>
        {range === 'custom' && (
          <>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-8 w-40" aria-label={t('from')} />
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-8 w-40" aria-label={t('to')} />
          </>
        )}
        {numbers.length > 1 && tab !== 'teams' && (
          <select value={number} onChange={(e) => setNumber(e.target.value)} className={SELECT} aria-label={t('number')}>
            <option value="">{t('allNumbers')}</option>
            {numbers.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label || n.display_phone || n.phone_number_id}
              </option>
            ))}
          </select>
        )}
        {teams.length > 0 && (tab === 'conversations' || tab === 'agents') && (
          <select value={team} onChange={(e) => setTeam(e.target.value)} className={SELECT} aria-label={t('team')}>
            <option value="">{t('allTeams')}</option>
            {teams.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        )}
      </div>

      {loading && <Loader2 className="size-5 animate-spin text-muted-foreground" />}
      {!loading && state?.error && <p className="rounded-md border border-border p-4 text-sm text-muted-foreground">{state.error}</p>}

      {!loading && !state?.error && tab === 'conversations' && (() => {
        const d = state!.data as ConvData;
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Tile label={t('conv.started')} value={d.totals.started} hint={t('conv.startedHint')} />
              <Tile label={t('conv.closed')} value={d.totals.closed} hint={t('conv.openNow', { count: d.totals.open_now })} />
              <Tile label={t('conv.firstReply')} value={formatSeconds(d.first_reply.median_s)} hint={t('conv.p90', { value: formatSeconds(d.first_reply.p90_s) })} />
              <Tile label={t('conv.resolution')} value={formatSeconds(d.resolution.median_s)} hint={t('conv.p90', { value: formatSeconds(d.resolution.p90_s) })} />
              <Tile label={t('conv.messagesIn')} value={d.totals.messages_in} />
              <Tile label={t('conv.messagesOut')} value={d.totals.messages_out} hint={t('conv.bot', { count: d.totals.messages_bot })} />
              <Tile label={t('conv.unanswered')} value={d.totals.unanswered} hint={t('conv.unansweredHint')} />
            </div>
            <Card>
              <CardHeader>
                <CardTitle className="text-sm text-foreground">{t('conv.perDay')}</CardTitle>
              </CardHeader>
              <CardContent>
                <BarChart
                  className="h-56"
                  data={d.daily.map((x) => ({ day: x.day.slice(5), [t('conv.started')]: x.started, [t('conv.closed')]: x.closed }))}
                  index="day"
                  categories={[t('conv.started'), t('conv.closed')]}
                  colors={['blue', 'emerald']}
                  allowDecimals={false}
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-sm text-foreground">{t('conv.busiest')}</CardTitle>
              </CardHeader>
              <CardContent>
                <Heatmap cells={d.heatmap} t={t} />
              </CardContent>
            </Card>
            <div className="grid gap-4 md:grid-cols-3">
              {numbers.length > 1 && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm text-foreground">{t('conv.byNumber')}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <Table head={[t('number'), t('conv.started')]} rows={d.by_number.map((x) => [numberName(x.id), x.count])} />
                  </CardContent>
                </Card>
              )}
              {teams.length > 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-sm text-foreground">{t('conv.byTeam')}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <Table head={[t('team'), t('conv.started')]} rows={d.by_team.map((x) => [teamName(x.id), x.count])} />
                  </CardContent>
                </Card>
              )}
              <Card>
                <CardHeader>
                  <CardTitle className="text-sm text-foreground">{t('conv.byTag')}</CardTitle>
                </CardHeader>
                <CardContent>
                  {d.by_tag.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t('none')}</p>
                  ) : (
                    <Table head={[t('tag'), t('conv.started')]} rows={d.by_tag.map((x) => [x.name, x.count])} />
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        );
      })()}

      {!loading && !state?.error && tab === 'agents' && (() => {
        const rows = state!.data as AgentRow[];
        return (
          <Card>
            <CardContent className="pt-4">
              {!state!.full && <p className="mb-2 text-xs text-muted-foreground">{t('agents.ownOnly')}</p>}
              <Table
                head={[t('agents.agent'), t('agents.chats'), t('agents.messages'), t('agents.firstReply'), t('agents.closed'), t('agents.openNow'), t('agents.csat'), t('agents.online')]}
                rows={rows.map((a) => [
                  a.name || t('unknown'),
                  a.chats,
                  a.messages,
                  formatSeconds(a.first_reply.median_s),
                  a.closed,
                  a.open_now,
                  a.csat_count ? `${pct(a.csat_happy, a.csat_count)} (${a.csat_count})` : '–',
                  formatSeconds(a.online_seconds),
                ])}
              />
            </CardContent>
          </Card>
        );
      })()}

      {!loading && !state?.error && tab === 'broadcasts' && (() => {
        const rows = state!.data as BroadcastRow[];
        const sum = (k: keyof BroadcastRow) => rows.reduce((n, r) => n + (Number(r[k]) || 0), 0);
        const cost = rows.reduce((n, r) => n + (r.charged_paise ?? r.estimated_paise ?? 0), 0);
        const estimated = rows.some((r) => !r.charged_paise && r.estimated_paise);
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              <Tile label={t('bc.sent')} value={sum('sent')} hint={t('bc.count', { count: rows.length })} />
              <Tile label={t('bc.delivered')} value={pct(sum('delivered'), sum('sent'))} />
              <Tile label={t('bc.read')} value={pct(sum('read'), sum('sent'))} />
              <Tile label={t('bc.replied')} value={pct(sum('replied'), sum('sent'))} />
              <Tile
                label={estimated ? t('bc.costEstimated') : t('bc.cost')}
                value={inr(cost || null)}
                hint={sum('replied') && cost ? t('bc.perReply', { value: inr(Math.round(cost / sum('replied'))) }) : undefined}
              />
            </div>
            <Card>
              <CardContent className="pt-4">
                {rows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t('none')}</p>
                ) : (
                  <Table
                    head={[t('bc.name'), t('bc.sent'), t('bc.delivered'), t('bc.read'), t('bc.replied'), t('bc.clicked'), t('bc.failed'), t('bc.cost')]}
                    rows={rows.map((b) => [
                      b.name,
                      b.sent,
                      pct(b.delivered, b.sent),
                      pct(b.read, b.sent),
                      pct(b.replied, b.sent),
                      b.clicked,
                      b.failed,
                      b.charged_paise ? inr(b.charged_paise) : b.estimated_paise ? `~${inr(b.estimated_paise)}` : '–',
                    ])}
                  />
                )}
              </CardContent>
            </Card>
          </div>
        );
      })()}

      {!loading && !state?.error && tab === 'teams' && (() => {
        const rows = state!.data as TeamRow[];
        return (
          <Card>
            <CardContent className="pt-4">
              {rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('teams.none')}</p>
              ) : (
                <Table
                  head={[t('team'), t('teams.members'), t('teams.waiting'), t('teams.open'), t('conv.started'), t('conv.closed'), t('teams.wait'), t('teams.waitP90')]}
                  rows={rows.map((x) => [x.name, x.members, x.queue_now, x.open_now, x.started, x.closed, formatSeconds(x.wait.median_s), formatSeconds(x.wait.p90_s)])}
                />
              )}
            </CardContent>
          </Card>
        );
      })()}
    </div>
  );
}

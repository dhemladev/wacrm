'use client';

import { use, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Loader2, Pause, Play, Plus, Trash2, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { createClient } from '@/lib/supabase/client';
import { useCan } from '@/hooks/use-can';
import { useWhatsAppNumbers } from '@/hooks/use-whatsapp-numbers';
import { describeDelay } from '@/lib/sequences/schedule';

type Unit = 'minutes' | 'hours' | 'days';
type Condition = 'always' | 'no_reply' | 'not_clicked';

interface StepDraft {
  delay_amount: number;
  delay_unit: Unit;
  send_at_minute: number | null;
  condition: Condition;
  kind: 'template' | 'text';
  template_name: string | null;
  template_language: string | null;
  variables: string[];
  text: string | null;
}

interface SeqDraft {
  name: string;
  description: string;
  status: 'draft' | 'active' | 'paused';
  stop_on_reply: boolean;
  stop_tag_id: string | null;
  allow_reenrol: boolean;
  quiet_start: number | null;
  quiet_end: number | null;
  whatsapp_config_id: string | null;
  segment_id: string | null;
  auto_enrol: boolean;
}

interface Stat {
  position: number;
  sent: number;
  delivered: number;
  read: number;
  replied: number;
  clicked: number;
  skipped: number;
  failed: number;
}

interface Enrollment {
  id: string;
  status: 'active' | 'completed' | 'stopped';
  next_position: number;
  next_run_at: string | null;
  stop_reason: string | null;
  enrolled_at: string;
  source: string;
  contact: { name: string | null; phone: string | null } | null;
}

const blankStep = (first: boolean): StepDraft => ({
  delay_amount: first ? 0 : 1,
  delay_unit: first ? 'minutes' : 'days',
  send_at_minute: null,
  condition: first ? 'always' : 'no_reply',
  kind: 'template',
  template_name: null,
  template_language: null,
  variables: [],
  text: null,
});

const blankSeq: SeqDraft = {
  name: '',
  description: '',
  status: 'draft',
  stop_on_reply: true,
  stop_tag_id: null,
  allow_reenrol: false,
  quiet_start: 21,
  quiet_end: 9,
  whatsapp_config_id: null,
  segment_id: null,
  auto_enrol: false,
};

const SELECT = 'h-9 rounded-md border border-border bg-muted px-2 text-sm text-foreground';
const varCount = (body: string | undefined) => {
  const nums = [...(body ?? '').matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
  return nums.length ? Math.max(...nums) : 0;
};
const minuteToTime = (m: number | null) => (m === null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
const timeToMinute = (v: string) => {
  const [h, m] = v.split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
};

/** Telesure R7: create or edit a drip sequence. */
export default function SequenceEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const isNew = id === 'new';
  const t = useTranslations('Sequences');
  const router = useRouter();
  const viewOnly = useCan('view-only');
  const { numbers } = useWhatsAppNumbers();
  const [seq, setSeq] = useState<SeqDraft>(blankSeq);
  const [steps, setSteps] = useState<StepDraft[]>([blankStep(true)]);
  const [stats, setStats] = useState<Stat[]>([]);
  const [totals, setTotals] = useState<{ enrolled: number; active: number; completed: number; stopped: number; reasons: Record<string, number> } | null>(null);
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [templates, setTemplates] = useState<{ name: string; language?: string; body_text: string }[]>([]);
  const [tags, setTags] = useState<{ id: string; name: string }[]>([]);
  const [segments, setSegments] = useState<{ id: string; name: string }[]>([]);
  const [people, setPeople] = useState<Enrollment[]>([]);
  const [peopleTab, setPeopleTab] = useState<'active' | 'completed' | 'stopped'>('active');
  const [enrolSegment, setEnrolSegment] = useState('');

  useEffect(() => {
    const db = createClient();
    void Promise.all([
      db.from('message_templates').select('name, language, body_text').eq('status', 'APPROVED').order('name'),
      db.from('tags').select('id, name').order('name'),
      db.from('contact_segments').select('id, name').order('name'),
    ]).then(([tp, tg, sg]) => {
      setTemplates((tp.data ?? []) as { name: string; language?: string; body_text: string }[]);
      setTags((tg.data ?? []) as { id: string; name: string }[]);
      setSegments((sg.data ?? []) as { id: string; name: string }[]);
    });
  }, []);

  // Bump to reload the sequence and the people list.
  const [reloadKey, setReloadKey] = useState(0);
  const refresh = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    if (isNew) return;
    let alive = true;
    void (async () => {
      const res = await fetch(`/api/sequences/${id}`, { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!alive) return;
      setLoading(false);
      if (!res.ok) {
        toast.error(body.error ?? t('loadFailed'));
        return;
      }
      const s = body.sequence as SeqDraft & { description: string | null };
      setSeq({ ...s, description: s.description ?? '' });
      setSteps(
        ((body.steps ?? []) as (StepDraft & { variables: unknown })[]).map((st) => ({
          ...st,
          variables: Array.isArray(st.variables) ? (st.variables as string[]) : [],
        })),
      );
      setStats(body.stats ?? []);
      setTotals(body.totals ?? null);
    })();
    return () => {
      alive = false;
    };
  }, [id, isNew, t, reloadKey]);

  useEffect(() => {
    if (isNew) return;
    let alive = true;
    void (async () => {
      const res = await fetch(`/api/sequences/${id}/enrollments?status=${peopleTab}`, { cache: 'no-store' });
      if (alive && res.ok) setPeople(((await res.json()).enrollments ?? []) as Enrollment[]);
    })();
    return () => {
      alive = false;
    };
  }, [id, isNew, peopleTab, reloadKey]);

  const templateByName = useMemo(() => new Map(templates.map((tp) => [tp.name, tp])), [templates]);
  const statByPos = useMemo(() => new Map(stats.map((s) => [s.position, s])), [stats]);

  function patchStep(i: number, patch: Partial<StepDraft>) {
    setSteps((list) => list.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  }
  function move(i: number, dir: -1 | 1) {
    setSteps((list) => {
      const next = [...list];
      const [item] = next.splice(i, 1);
      next.splice(i + dir, 0, item);
      return next;
    });
  }

  async function save() {
    setSaving(true);
    const payload = { sequence: { ...seq, description: seq.description || null }, steps };
    const res = await fetch(isNew ? '/api/sequences' : `/api/sequences/${id}`, {
      method: isNew ? 'POST' : 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      toast.error(body.error ?? t('saveFailed'));
      return;
    }
    toast.success(t('saved'));
    if (isNew) router.replace(`/sequences/${body.id}`);
    else refresh();
  }

  async function setStatus(status: 'active' | 'paused') {
    const res = await fetch(`/api/sequences/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) toast.error(body.error ?? t('saveFailed'));
    else {
      setSeq((s) => ({ ...s, status }));
      toast.success(status === 'active' ? t('turnedOn') : t('paused'));
    }
  }

  async function remove() {
    if (!window.confirm(t('confirmDelete', { name: seq.name }))) return;
    const res = await fetch(`/api/sequences/${id}`, { method: 'DELETE' });
    if (res.ok) router.replace('/sequences');
    else toast.error(t('saveFailed'));
  }

  async function enrolFromSegment() {
    if (!enrolSegment) return;
    const res = await fetch(`/api/sequences/${id}/enroll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ segment_id: enrolSegment }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(body.error ?? t('saveFailed'));
      return;
    }
    toast.success(t('enrolResult', { enrolled: body.enrolled ?? 0, already: body.alreadyIn ?? 0, opted: body.optedOut ?? 0 }));
    refresh();
  }

  async function stopOne(enrollmentId: string) {
    const res = await fetch(`/api/sequences/${id}/enrollments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enrollment_id: enrollmentId }) });
    if (res.ok) {
      refresh();
    }
  }

  if (loading) return <Loader2 className="size-5 animate-spin text-muted-foreground" />;
  const ro = viewOnly;

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/sequences" className="text-sm text-muted-foreground hover:underline">
          ← {t('title')}
        </Link>
        <div className="flex-1" />
        {!isNew && !ro && (
          <>
            {seq.status === 'active' ? (
              <Button size="sm" variant="outline" onClick={() => void setStatus('paused')}>
                <Pause className="size-4" />
                {t('pause')}
              </Button>
            ) : (
              <Button size="sm" variant="outline" onClick={() => void setStatus('active')}>
                <Play className="size-4" />
                {t('turnOn')}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void remove()} aria-label={t('delete')}>
              <Trash2 className="size-4" />
            </Button>
          </>
        )}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-foreground">{isNew ? t('new') : seq.name}</CardTitle>
          <CardDescription>{isNew ? t('newHelp') : t(`statusHelp.${seq.status}`)}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="block text-xs text-muted-foreground">{t('name')}</span>
              <Input value={seq.name} onChange={(e) => setSeq({ ...seq, name: e.target.value })} maxLength={80} disabled={ro} />
            </label>
            <label className="space-y-1">
              <span className="block text-xs text-muted-foreground">{t('number')}</span>
              <select className={`${SELECT} w-full`} value={seq.whatsapp_config_id ?? ''} onChange={(e) => setSeq({ ...seq, whatsapp_config_id: e.target.value || null })} disabled={ro}>
                <option value="">{t('mainNumber')}</option>
                {numbers.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label || n.display_phone || n.phone_number_id}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block space-y-1">
            <span className="block text-xs text-muted-foreground">{t('description')}</span>
            <Input value={seq.description} onChange={(e) => setSeq({ ...seq, description: e.target.value })} maxLength={500} disabled={ro} />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex items-center justify-between gap-3 rounded-md border border-border p-2">
              <span>{t('stopOnReply')}</span>
              <Switch checked={seq.stop_on_reply} onCheckedChange={(v) => setSeq({ ...seq, stop_on_reply: v })} disabled={ro} />
            </label>
            <label className="flex items-center justify-between gap-3 rounded-md border border-border p-2">
              <span>{t('allowReenrol')}</span>
              <Switch checked={seq.allow_reenrol} onCheckedChange={(v) => setSeq({ ...seq, allow_reenrol: v })} disabled={ro} />
            </label>
            <label className="space-y-1">
              <span className="block text-xs text-muted-foreground">{t('stopTag')}</span>
              <select className={`${SELECT} w-full`} value={seq.stop_tag_id ?? ''} onChange={(e) => setSeq({ ...seq, stop_tag_id: e.target.value || null })} disabled={ro}>
                <option value="">{t('noStopTag')}</option>
                {tags.map((tg) => (
                  <option key={tg.id} value={tg.id}>
                    {tg.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="space-y-1">
              <span className="block text-xs text-muted-foreground">{t('quietHours')}</span>
              <div className="flex items-center gap-2">
                <Switch
                  checked={seq.quiet_start !== null}
                  onCheckedChange={(v) => setSeq({ ...seq, quiet_start: v ? 21 : null, quiet_end: v ? 9 : null })}
                  disabled={ro}
                />
                {seq.quiet_start !== null && (
                  <>
                    <select className={SELECT} value={seq.quiet_start} onChange={(e) => setSeq({ ...seq, quiet_start: Number(e.target.value) })} disabled={ro}>
                      {Array.from({ length: 24 }, (_, h) => (
                        <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>
                      ))}
                    </select>
                    <span className="text-muted-foreground">–</span>
                    <select className={SELECT} value={seq.quiet_end ?? 9} onChange={(e) => setSeq({ ...seq, quiet_end: Number(e.target.value) })} disabled={ro}>
                      {Array.from({ length: 24 }, (_, h) => (
                        <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>
                      ))}
                    </select>
                  </>
                )}
              </div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t('safetyNote')}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-foreground">{t('messages')}</CardTitle>
          <CardDescription>{t('messagesHelp')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {steps.map((s, i) => {
            const tp = s.template_name ? templateByName.get(s.template_name) : undefined;
            const nVars = varCount(tp?.body_text);
            const st = statByPos.get(i + 1);
            return (
              <div key={i} className="space-y-2 rounded-lg border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex size-6 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">{i + 1}</span>
                  <span className="text-xs text-muted-foreground">{describeDelay(s, i === 0)}</span>
                  <div className="flex-1" />
                  {!ro && (
                    <>
                      <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('moveUp')}>
                        <ArrowUp className="size-3" />
                      </Button>
                      <Button size="sm" variant="ghost" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label={t('moveDown')}>
                        <ArrowDown className="size-3" />
                      </Button>
                      <Button size="sm" variant="ghost" disabled={steps.length === 1} onClick={() => setSteps((l) => l.filter((_, j) => j !== i))} aria-label={t('removeStep')}>
                        <Trash2 className="size-3" />
                      </Button>
                    </>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">{i === 0 ? t('waitFirst') : t('waitAfter')}</span>
                  <Input
                    className="w-20"
                    inputMode="numeric"
                    value={String(s.delay_amount)}
                    onChange={(e) => patchStep(i, { delay_amount: Number(e.target.value.replace(/[^\d]/g, '') || 0) })}
                    disabled={ro}
                  />
                  <select className={SELECT} value={s.delay_unit} onChange={(e) => patchStep(i, { delay_unit: e.target.value as Unit, send_at_minute: e.target.value === 'days' ? s.send_at_minute : null })} disabled={ro}>
                    <option value="minutes">{t('units.minutes')}</option>
                    <option value="hours">{t('units.hours')}</option>
                    <option value="days">{t('units.days')}</option>
                  </select>
                  {s.delay_unit === 'days' && (
                    <label className="flex items-center gap-1 text-xs text-muted-foreground">
                      {t('atTime')}
                      <Input type="time" className="w-28" value={minuteToTime(s.send_at_minute)} onChange={(e) => patchStep(i, { send_at_minute: e.target.value ? timeToMinute(e.target.value) : null })} disabled={ro} />
                    </label>
                  )}
                  {i > 0 && (
                    <select className={SELECT} value={s.condition} onChange={(e) => patchStep(i, { condition: e.target.value as Condition })} disabled={ro}>
                      <option value="always">{t('conditions.always')}</option>
                      <option value="no_reply">{t('conditions.no_reply')}</option>
                      <option value="not_clicked">{t('conditions.not_clicked')}</option>
                    </select>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {i > 0 && (
                    <select className={SELECT} value={s.kind} onChange={(e) => patchStep(i, { kind: e.target.value as 'template' | 'text' })} disabled={ro}>
                      <option value="template">{t('kind.template')}</option>
                      <option value="text">{t('kind.text')}</option>
                    </select>
                  )}
                  {s.kind === 'template' && (
                    <select
                      className={`${SELECT} min-w-56 flex-1`}
                      value={s.template_name ?? ''}
                      onChange={(e) => {
                        const pick = templateByName.get(e.target.value);
                        patchStep(i, { template_name: e.target.value || null, template_language: pick?.language ?? null, variables: Array.from({ length: varCount(pick?.body_text) }, () => '') });
                      }}
                      disabled={ro}
                    >
                      <option value="">{t('chooseTemplate')}</option>
                      {templates.map((tp2) => (
                        <option key={`${tp2.name}-${tp2.language}`} value={tp2.name}>
                          {tp2.name}
                          {tp2.language ? ` (${tp2.language})` : ''}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                {s.kind === 'template' && tp && <p className="whitespace-pre-wrap rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">{tp.body_text}</p>}
                {s.kind === 'template' && nVars > 0 && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {Array.from({ length: nVars }, (_, v) => (
                      <Input
                        key={v}
                        value={s.variables[v] ?? ''}
                        onChange={(e) => {
                          const vars = [...s.variables];
                          vars[v] = e.target.value;
                          patchStep(i, { variables: vars });
                        }}
                        placeholder={t('variable', { n: v + 1 })}
                        disabled={ro}
                      />
                    ))}
                    <p className="text-xs text-muted-foreground sm:col-span-2">{t.raw('variableHelp') as string}</p>
                  </div>
                )}
                {s.kind === 'text' && (
                  <>
                    <Textarea value={s.text ?? ''} onChange={(e) => patchStep(i, { text: e.target.value })} maxLength={4096} className="bg-muted" disabled={ro} />
                    <p className="text-xs text-muted-foreground">{t('textHelp')}</p>
                  </>
                )}
                {st && (
                  <p className="text-xs text-muted-foreground">
                    {t('stepStats', { sent: st.sent, delivered: st.delivered, read: st.read, replied: st.replied, clicked: st.clicked, skipped: st.skipped, failed: st.failed })}
                  </p>
                )}
              </div>
            );
          })}
          {!ro && steps.length < 30 && (
            <Button variant="outline" size="sm" onClick={() => setSteps((l) => [...l, blankStep(false)])}>
              <Plus className="size-4" />
              {t('addStep')}
            </Button>
          )}
        </CardContent>
      </Card>

      {!ro && (
        <div className="flex gap-2">
          <Button onClick={() => void save()} disabled={saving || !seq.name.trim()}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            {isNew ? t('create') : t('save')}
          </Button>
        </div>
      )}

      {!isNew && (
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('people')}</CardTitle>
            <CardDescription>
              {totals ? t('totals', { enrolled: totals.enrolled, active: totals.active, completed: totals.completed, stopped: totals.stopped }) : ''}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {!ro && (
              <div className="space-y-2 rounded-md border border-border p-3">
                <p className="font-medium text-foreground">{t('addPeople')}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <select className={`${SELECT} min-w-56 flex-1`} value={enrolSegment} onChange={(e) => setEnrolSegment(e.target.value)}>
                    <option value="">{t('chooseSegment')}</option>
                    {segments.map((sg) => (
                      <option key={sg.id} value={sg.id}>
                        {sg.name}
                      </option>
                    ))}
                  </select>
                  <Button size="sm" variant="outline" onClick={() => void enrolFromSegment()} disabled={!enrolSegment || seq.status === 'draft'}>
                    <UserPlus className="size-4" />
                    {t('enrolNow')}
                  </Button>
                </div>
                <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <Switch
                    checked={seq.auto_enrol}
                    onCheckedChange={(v) => setSeq({ ...seq, auto_enrol: v, segment_id: v ? enrolSegment || seq.segment_id : seq.segment_id })}
                  />
                  {t('autoEnrolLabel', { segment: segments.find((sg) => sg.id === (seq.segment_id ?? enrolSegment))?.name ?? '…' })}
                </label>
                <p className="text-xs text-muted-foreground">{t('otherWays')}</p>
                {seq.status === 'draft' && <p className="text-xs text-amber-400">{t('turnOnFirst')}</p>}
              </div>
            )}
            <div className="flex gap-1">
              {(['active', 'completed', 'stopped'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setPeopleTab(tab)}
                  className={`rounded px-3 py-1 text-xs ${peopleTab === tab ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}
                >
                  {t(`tabs.${tab}`)}
                </button>
              ))}
            </div>
            {people.length === 0 ? (
              <p className="text-muted-foreground">{t('noPeople')}</p>
            ) : (
              <ul className="divide-y divide-border">
                {people.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-2 py-2">
                    <span className="min-w-0 flex-1 truncate text-foreground">{p.contact?.name || p.contact?.phone || '—'}</span>
                    <span className="text-xs text-muted-foreground">
                      {p.status === 'active'
                        ? t('nextMessage', { n: p.next_position, when: p.next_run_at ? new Date(p.next_run_at).toLocaleString() : '—' })
                        : p.status === 'stopped'
                          ? t(`reasons.${p.stop_reason ?? 'manual'}`)
                          : t('finished')}
                    </span>
                    {p.status === 'active' && !ro && (
                      <Button size="sm" variant="ghost" onClick={() => void stopOne(p.id)}>
                        {t('stop')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

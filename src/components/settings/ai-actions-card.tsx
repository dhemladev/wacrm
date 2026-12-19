'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Copy, Loader2, Plus, Trash2, Wand2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

type BuiltIn = 'lookup_order' | 'save_lead' | 'add_tag' | 'move_deal_stage' | 'hand_off';
const BUILT_INS: BuiltIn[] = ['lookup_order', 'save_lead', 'add_tag', 'move_deal_stage', 'hand_off'];

interface Settings extends Record<BuiltIn, boolean> {
  tag_ids: string[];
  stage_ids: string[];
}
interface Param {
  name: string;
  type: 'string' | 'number' | 'boolean';
  description: string;
  required: boolean;
}
interface Custom {
  id: string;
  name: string;
  description: string;
  params: Param[];
  url: string;
  enabled: boolean;
}
interface Data {
  enabled: boolean;
  configured: boolean;
  settings: Settings;
  custom: Custom[];
  tags: { id: string; name: string }[];
  stages: { id: string; label: string }[];
}

const blankAction = () => ({ name: '', description: '', url: '', params: [] as Param[] });

/** Telesure R6: what the AI agent may do (built-in actions and custom webhooks). */
export function AiActionsCard({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations('Settings.aiActions');
  const [data, setData] = useState<Data | null>(null);
  const [draft, setDraft] = useState<ReturnType<typeof blankAction> | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/ai/actions', { cache: 'no-store' });
    if (res.ok) setData(await res.json());
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await fetch('/api/ai/actions', { cache: 'no-store' });
      if (alive && res.ok) setData(await res.json());
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (!data || !canEdit) return null;

  async function saveSettings(next: Settings) {
    setData((d) => (d ? { ...d, settings: next } : d));
    const res = await fetch('/api/ai/actions', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: next }) });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      toast.error(body.error || t('saveFailed'));
      await load();
    }
  }

  async function addAction() {
    if (!draft) return;
    setSaving(true);
    const res = await fetch('/api/ai/actions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft) });
    const body = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      toast.error(body.error || t('saveFailed'));
      return;
    }
    setSecret(body.secret);
    setDraft(null);
    await load();
  }

  async function patchAction(id: string, patch: Partial<Custom>) {
    await fetch(`/api/ai/actions/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    await load();
  }

  async function removeAction(a: Custom) {
    if (!window.confirm(t('confirmDelete', { name: a.name }))) return;
    await fetch(`/api/ai/actions/${a.id}`, { method: 'DELETE' });
    await load();
  }

  const s = data.settings;
  const toggleId = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <Wand2 className="size-4 text-primary" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {!data.enabled ? (
          <p className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-amber-300">{t('notInPlan')}</p>
        ) : !data.configured ? (
          <p className="text-muted-foreground">{t('setupFirst')}</p>
        ) : (
          <>
            <div className="space-y-3">
              {BUILT_INS.map((k) => (
                <div key={k} className="space-y-1">
                  <label className="flex items-start justify-between gap-3">
                    <span>
                      <span className="text-foreground">{t(`builtIn.${k}.label`)}</span>
                      <span className="block text-xs text-muted-foreground">{t(`builtIn.${k}.hint`)}</span>
                    </span>
                    <Switch checked={s[k]} onCheckedChange={(v) => void saveSettings({ ...s, [k]: v })} />
                  </label>
                  {k === 'add_tag' && s.add_tag && (
                    <div className="flex flex-wrap gap-1 pl-1">
                      {data.tags.length === 0 && <span className="text-xs text-muted-foreground">{t('noTags')}</span>}
                      {data.tags.map((tag) => (
                        <button
                          key={tag.id}
                          type="button"
                          onClick={() => void saveSettings({ ...s, tag_ids: toggleId(s.tag_ids, tag.id) })}
                          className={`rounded px-2 py-0.5 text-xs ${s.tag_ids.includes(tag.id) ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}
                        >
                          {tag.name}
                        </button>
                      ))}
                    </div>
                  )}
                  {k === 'move_deal_stage' && s.move_deal_stage && (
                    <div className="flex flex-wrap gap-1 pl-1">
                      {data.stages.length === 0 && <span className="text-xs text-muted-foreground">{t('noStages')}</span>}
                      {data.stages.map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => void saveSettings({ ...s, stage_ids: toggleId(s.stage_ids, st.id) })}
                          className={`rounded px-2 py-0.5 text-xs ${s.stage_ids.includes(st.id) ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="space-y-2 border-t border-border pt-3">
              <p className="font-medium text-foreground">{t('customTitle')}</p>
              <p className="text-xs text-muted-foreground">{t('customHelp')}</p>
              {secret && (
                <div className="space-y-1 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-2 text-xs">
                  <p className="text-emerald-400">{t('secretOnce')}</p>
                  <div className="flex items-center gap-2">
                    <code className="truncate">{secret}</code>
                    <Button variant="ghost" size="sm" onClick={() => void navigator.clipboard.writeText(secret).then(() => toast.success(t('copied')))}>
                      <Copy className="size-3" />
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setSecret(null)}>
                      {t('done')}
                    </Button>
                  </div>
                </div>
              )}
              {data.custom.map((a) => (
                <div key={a.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-mono text-foreground">{a.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{a.description}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {a.url}
                      {a.params.length > 0 ? ` · ${a.params.map((p) => p.name + (p.required ? '*' : '')).join(', ')}` : ''}
                    </p>
                  </div>
                  <Switch checked={a.enabled} onCheckedChange={(v) => void patchAction(a.id, { enabled: v })} />
                  <Button variant="ghost" size="sm" onClick={() => void removeAction(a)} aria-label={t('delete')}>
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}

              {draft ? (
                <div className="space-y-2 rounded-md border border-primary/40 p-3">
                  <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} placeholder={t('namePlaceholder')} maxLength={40} />
                  <Input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder={t('descriptionPlaceholder')} maxLength={500} />
                  <Input value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} placeholder="https://" />
                  <p className="text-xs text-muted-foreground">{t('paramsTitle')}</p>
                  {draft.params.map((p, i) => (
                    <div key={i} className="flex flex-wrap items-center gap-2">
                      <Input
                        value={p.name}
                        onChange={(e) => setDraft({ ...draft, params: draft.params.map((x, j) => (j === i ? { ...x, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') } : x)) })}
                        placeholder={t('paramName')}
                        className="w-36"
                      />
                      <select
                        value={p.type}
                        onChange={(e) => setDraft({ ...draft, params: draft.params.map((x, j) => (j === i ? { ...x, type: e.target.value as Param['type'] } : x)) })}
                        className="h-9 rounded-md border border-border bg-muted px-2 text-sm"
                      >
                        <option value="string">{t('types.string')}</option>
                        <option value="number">{t('types.number')}</option>
                        <option value="boolean">{t('types.boolean')}</option>
                      </select>
                      <Input
                        value={p.description}
                        onChange={(e) => setDraft({ ...draft, params: draft.params.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)) })}
                        placeholder={t('paramDescription')}
                        className="min-w-40 flex-1"
                      />
                      <label className="flex items-center gap-1 text-xs">
                        <input
                          type="checkbox"
                          checked={p.required}
                          onChange={(e) => setDraft({ ...draft, params: draft.params.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)) })}
                        />
                        {t('required')}
                      </label>
                      <Button variant="ghost" size="sm" onClick={() => setDraft({ ...draft, params: draft.params.filter((_, j) => j !== i) })}>
                        <Trash2 className="size-3" />
                      </Button>
                    </div>
                  ))}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setDraft({ ...draft, params: [...draft.params, { name: '', type: 'string', description: '', required: false }] })}
                    disabled={draft.params.length >= 10}
                  >
                    <Plus className="size-3" />
                    {t('addParam')}
                  </Button>
                  <div className="flex gap-2">
                    <Button onClick={() => void addAction()} disabled={saving || !draft.name || !draft.url}>
                      {saving && <Loader2 className="size-4 animate-spin" />}
                      {t('save')}
                    </Button>
                    <Button variant="ghost" onClick={() => setDraft(null)}>
                      {t('cancel')}
                    </Button>
                  </div>
                </div>
              ) : (
                data.custom.length < 20 && (
                  <Button variant="outline" size="sm" onClick={() => setDraft(blankAction())}>
                    <Plus className="size-4" />
                    {t('addCustom')}
                  </Button>
                )
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Copy, Download, Globe, Link2, Loader2, Pencil, Plus, QrCode, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { createClient } from '@/lib/supabase/client';
import { useCan } from '@/hooks/use-can';
import { useWhatsAppNumbers } from '@/hooks/use-whatsapp-numbers';
import { DEFAULT_WIDGET, type WidgetSettings } from '@/lib/growth/links';

interface LinkRow {
  id: string;
  kind: 'link' | 'widget';
  name: string;
  code: string;
  address: string;
  whatsapp_config_id: string | null;
  prefill_text: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  tag_id: string | null;
  widget: Partial<WidgetSettings>;
  enabled: boolean;
  clicks: number;
  period: { clicks: number; chats: number; contacts: number };
}

type Draft = Omit<LinkRow, 'id' | 'code' | 'address' | 'clicks' | 'period'> & { id?: string; code?: string };

const SELECT = 'h-9 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground';
const blank = (kind: 'link' | 'widget'): Draft => ({
  kind,
  name: '',
  whatsapp_config_id: null,
  prefill_text: kind === 'widget' ? 'Hi! I have a question.' : '',
  utm_source: null,
  utm_medium: null,
  utm_campaign: null,
  tag_id: null,
  widget: kind === 'widget' ? { ...DEFAULT_WIDGET } : {},
  enabled: true,
});

/** Telesure R7: WhatsApp links, QR codes and the website chat widget. */
export default function GrowthPage() {
  const t = useTranslations('Growth');
  const canEdit = useCan('send-messages');
  const { numbers } = useWhatsAppNumbers();
  const [links, setLinks] = useState<LinkRow[] | null>(null);
  const [widgetAllowed, setWidgetAllowed] = useState(false);
  const [days, setDays] = useState(30);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [qrFor, setQrFor] = useState<string | null>(null);
  const [tags, setTags] = useState<{ id: string; name: string }[]>([]);
  const [reloadKey, setReloadKey] = useState(0);
  const refresh = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await fetch(`/api/growth/links?days=${days}`, { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!alive) return;
      if (!res.ok) {
        toast.error(body.error ?? t('loadFailed'));
        setLinks([]);
        return;
      }
      setLinks(body.links ?? []);
      setWidgetAllowed(!!body.widgetAllowed);
    })();
    return () => {
      alive = false;
    };
  }, [days, reloadKey, t]);

  useEffect(() => {
    void createClient()
      .from('tags')
      .select('id, name')
      .order('name')
      .then(({ data }) => setTags((data ?? []) as { id: string; name: string }[]));
  }, []);

  async function save() {
    if (!draft) return;
    setSaving(true);
    const res = await fetch(draft.id ? `/api/growth/links/${draft.id}` : '/api/growth/links', {
      method: draft.id ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft),
    });
    const body = await res.json().catch(() => ({}));
    setSaving(false);
    if (!res.ok) {
      toast.error(body.error ?? t('saveFailed'));
      return;
    }
    toast.success(t('saved'));
    if (!draft.id && body.id) setDraft({ ...draft, id: body.id, code: body.code });
    refresh();
  }

  async function remove(l: LinkRow) {
    if (!window.confirm(t('confirmDelete', { name: l.name }))) return;
    const res = await fetch(`/api/growth/links/${l.id}`, { method: 'DELETE' });
    if (res.ok) refresh();
    else toast.error(t('saveFailed'));
  }

  function copy(text: string) {
    void navigator.clipboard.writeText(text).then(() => toast.success(t('copied')));
  }

  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const snippet = (code: string) => `<script src="${origin}/widget.js" data-id="${code}" async></script>`;
  const w = { ...DEFAULT_WIDGET, ...(draft?.widget ?? {}) } as WidgetSettings;
  const setW = (patch: Partial<WidgetSettings>) => draft && setDraft({ ...draft, widget: { ...w, ...patch } });

  if (!links) return <Loader2 className="size-5 animate-spin text-muted-foreground" />;

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1">
          <h1 className="text-xl font-semibold text-foreground">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        {canEdit && (
          <>
            <Button variant="outline" onClick={() => setDraft(blank('link'))}>
              <Link2 className="size-4" />
              {t('newLink')}
            </Button>
            <Button variant="outline" onClick={() => setDraft(blank('widget'))} disabled={!widgetAllowed} title={widgetAllowed ? undefined : t('widgetNotInPlan')}>
              <Globe className="size-4" />
              {t('newWidget')}
            </Button>
          </>
        )}
      </div>

      {draft && (
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{draft.id ? draft.name : draft.kind === 'widget' ? t('newWidget') : t('newLink')}</CardTitle>
            <CardDescription>{draft.kind === 'widget' ? t('widgetHelp') : t('linkHelp')}</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-5 text-sm lg:grid-cols-[1fr_300px]">
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="block text-xs text-muted-foreground">{t('name')}</span>
                  <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={80} placeholder={draft.kind === 'widget' ? t('widgetNamePh') : t('linkNamePh')} />
                </label>
                <label className="space-y-1">
                  <span className="block text-xs text-muted-foreground">{t('number')}</span>
                  <select className={SELECT} value={draft.whatsapp_config_id ?? ''} onChange={(e) => setDraft({ ...draft, whatsapp_config_id: e.target.value || null })}>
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
                <span className="block text-xs text-muted-foreground">{t('prefill')}</span>
                <Textarea value={draft.prefill_text ?? ''} onChange={(e) => setDraft({ ...draft, prefill_text: e.target.value })} maxLength={500} className="bg-muted" rows={2} />
                <span className="block text-xs text-muted-foreground">{t('prefillHelp')}</span>
              </label>
              <div className="grid gap-3 sm:grid-cols-3">
                {(['utm_source', 'utm_medium', 'utm_campaign'] as const).map((k) => (
                  <label key={k} className="space-y-1">
                    <span className="block text-xs text-muted-foreground">{t(`utm.${k}`)}</span>
                    <Input value={draft[k] ?? ''} onChange={(e) => setDraft({ ...draft, [k]: e.target.value || null })} maxLength={100} />
                  </label>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="block text-xs text-muted-foreground">{t('tag')}</span>
                  <select className={SELECT} value={draft.tag_id ?? ''} onChange={(e) => setDraft({ ...draft, tag_id: e.target.value || null })}>
                    <option value="">{t('noTag')}</option>
                    {tags.map((tg) => (
                      <option key={tg.id} value={tg.id}>
                        {tg.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center justify-between gap-3 self-end rounded-md border border-border p-2">
                  <span>{t('enabled')}</span>
                  <Switch checked={draft.enabled} onCheckedChange={(v) => setDraft({ ...draft, enabled: v })} />
                </label>
              </div>

              {draft.kind === 'widget' && (
                <div className="space-y-3 rounded-md border border-border p-3">
                  <p className="font-medium text-foreground">{t('look')}</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="block text-xs text-muted-foreground">{t('buttonText')}</span>
                      <Input value={w.button_text} onChange={(e) => setW({ button_text: e.target.value })} maxLength={30} />
                    </label>
                    <div className="flex items-end gap-3">
                      <label className="space-y-1">
                        <span className="block text-xs text-muted-foreground">{t('color')}</span>
                        <input type="color" value={w.color} onChange={(e) => setW({ color: e.target.value })} className="h-9 w-14 rounded border border-border bg-muted" />
                      </label>
                      <label className="flex-1 space-y-1">
                        <span className="block text-xs text-muted-foreground">{t('position')}</span>
                        <select className={SELECT} value={w.position} onChange={(e) => setW({ position: e.target.value as 'left' | 'right' })}>
                          <option value="right">{t('right')}</option>
                          <option value="left">{t('left')}</option>
                        </select>
                      </label>
                    </div>
                    <label className="space-y-1 sm:col-span-2">
                      <span className="block text-xs text-muted-foreground">{t('greeting')}</span>
                      <Input value={w.greeting} onChange={(e) => setW({ greeting: e.target.value })} maxLength={200} />
                    </label>
                    <label className="space-y-1">
                      <span className="block text-xs text-muted-foreground">{t('agentName')}</span>
                      <Input value={w.agent_name} onChange={(e) => setW({ agent_name: e.target.value })} maxLength={50} />
                    </label>
                    <label className="space-y-1">
                      <span className="block text-xs text-muted-foreground">{t('avatar')}</span>
                      <Input value={w.avatar_url ?? ''} onChange={(e) => setW({ avatar_url: e.target.value || null })} placeholder="https://" maxLength={500} />
                    </label>
                    <label className="space-y-1">
                      <span className="block text-xs text-muted-foreground">{t('delay')}</span>
                      <Input inputMode="numeric" value={String(w.delay_seconds)} onChange={(e) => setW({ delay_seconds: Math.min(120, Number(e.target.value.replace(/\D/g, '') || 0)) })} />
                    </label>
                    <div className="flex items-end gap-4">
                      <label className="flex items-center gap-2">
                        <Switch checked={w.mobile} onCheckedChange={(v) => setW({ mobile: v })} />
                        {t('phones')}
                      </label>
                      <label className="flex items-center gap-2">
                        <Switch checked={w.desktop} onCheckedChange={(v) => setW({ desktop: v })} />
                        {t('computers')}
                      </label>
                    </div>
                    <label className="space-y-1">
                      <span className="block text-xs text-muted-foreground">{t('showOn')}</span>
                      <Input value={w.show_on.join(', ')} onChange={(e) => setW({ show_on: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} placeholder="/pricing, /contact" />
                    </label>
                    <label className="space-y-1">
                      <span className="block text-xs text-muted-foreground">{t('hideOn')}</span>
                      <Input value={w.hide_on.join(', ')} onChange={(e) => setW({ hide_on: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} placeholder="/checkout" />
                    </label>
                  </div>
                </div>
              )}

              <div className="flex gap-2">
                <Button onClick={() => void save()} disabled={saving || !draft.name.trim()}>
                  {saving && <Loader2 className="size-4 animate-spin" />}
                  {draft.id ? t('save') : t('create')}
                </Button>
                <Button variant="ghost" onClick={() => setDraft(null)}>
                  {t('close')}
                </Button>
              </div>
            </div>

            <div className="space-y-3">
              {draft.kind === 'widget' ? (
                <>
                  <p className="text-xs text-muted-foreground">{t('preview')}</p>
                  <div className="relative h-72 overflow-hidden rounded-lg border border-border bg-white">
                    <div className={`absolute bottom-3 flex flex-col gap-2 ${w.position === 'left' ? 'left-3 items-start' : 'right-3 items-end'}`}>
                      {w.greeting && (
                        <div className="max-w-[220px] rounded-xl bg-white p-3 text-xs text-neutral-900 shadow-lg ring-1 ring-black/5">
                          {(w.agent_name || w.avatar_url) && (
                            <div className="mb-1 flex items-center gap-2 font-semibold">
                              {w.avatar_url && /^https:\/\//.test(w.avatar_url) && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={w.avatar_url} alt="" className="size-6 rounded-full object-cover" />
                              )}
                              {w.agent_name}
                            </div>
                          )}
                          {w.greeting}
                        </div>
                      )}
                      <span className="rounded-full px-4 py-2 text-sm font-semibold text-white shadow-lg" style={{ background: w.color }}>
                        {w.button_text || 'Chat with us'}
                      </span>
                    </div>
                  </div>
                  {draft.code ? (
                    <div className="space-y-1">
                      <p className="text-xs text-muted-foreground">{t('install')}</p>
                      <pre className="whitespace-pre-wrap break-all rounded-md bg-muted p-2 text-xs text-foreground">{snippet(draft.code)}</pre>
                      <Button size="sm" variant="outline" onClick={() => copy(snippet(draft.code!))}>
                        <Copy className="size-4" />
                        {t('copyCode')}
                      </Button>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">{t('installAfterSave')}</p>
                  )}
                </>
              ) : (
                <p className="text-xs text-muted-foreground">{t('linkSideHelp')}</p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-foreground">{t('sources')}</CardTitle>
            <CardDescription>{t('sourcesHelp')}</CardDescription>
          </div>
          <select className="h-8 rounded-md border border-border bg-muted px-2 text-sm text-foreground" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>{t('lastDays', { n: 7 })}</option>
            <option value={30}>{t('lastDays', { n: 30 })}</option>
            <option value={90}>{t('lastDays', { n: 90 })}</option>
          </select>
        </CardHeader>
        <CardContent>
          {links.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('empty')}</p>
          ) : (
            <ul className="divide-y divide-border">
              {links.map((l) => (
                <li key={l.id} className="space-y-2 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    {l.kind === 'widget' ? <Globe className="size-4 text-muted-foreground" /> : <Link2 className="size-4 text-muted-foreground" />}
                    <span className="font-medium text-foreground">{l.name}</span>
                    {!l.enabled && <span className="rounded bg-muted px-1.5 text-xs text-muted-foreground">{t('off')}</span>}
                    <span className="text-xs text-muted-foreground">{t('stats', { clicks: l.period.clicks, chats: l.period.chats, contacts: l.period.contacts })}</span>
                    <div className="flex-1" />
                    <Button size="sm" variant="ghost" onClick={() => copy(l.kind === 'widget' ? snippet(l.code) : l.address)} aria-label={t('copy')}>
                      <Copy className="size-4" />
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setQrFor(qrFor === l.id ? null : l.id)} aria-label={t('qr')}>
                      <QrCode className="size-4" />
                    </Button>
                    {canEdit && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setDraft({ ...l, widget: l.widget ?? {} })} aria-label={t('edit')}>
                          <Pencil className="size-4" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => void remove(l)} aria-label={t('delete')}>
                          <Trash2 className="size-4" />
                        </Button>
                      </>
                    )}
                  </div>
                  <p className="break-all text-xs text-muted-foreground">{l.address}</p>
                  {qrFor === l.id && (
                    <div className="flex flex-wrap items-end gap-3">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/growth/links/${l.id}/qr?format=svg`} alt={t('qr')} className="size-40 rounded bg-white p-1" />
                      <div className="flex gap-2">
                        <a href={`/api/growth/links/${l.id}/qr?format=png&download=1`}>
                          <Button size="sm" variant="outline">
                            <Download className="size-4" />
                            PNG
                          </Button>
                        </a>
                        <a href={`/api/growth/links/${l.id}/qr?format=svg&download=1`}>
                          <Button size="sm" variant="outline">
                            <Download className="size-4" />
                            SVG
                          </Button>
                        </a>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {canEdit && links.length === 0 && (
            <Button className="mt-3" variant="outline" size="sm" onClick={() => setDraft(blank('link'))}>
              <Plus className="size-4" />
              {t('newLink')}
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

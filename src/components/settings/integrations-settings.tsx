'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { AlertCircle, Copy, Loader2, Lock, Pause, Play, Send, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { SettingsPanelHead } from './settings-panel-head';
import { useAuth } from '@/hooks/use-auth';
import { useAccountAccess } from '@/components/layout/platform-access-gate';
import { hasFeature } from '@/lib/platform/access';
import { createClient } from '@/lib/supabase/client';
import { WEBHOOK_EVENTS, type WebhookEvent } from '@/lib/webhooks/events';

interface Outgoing {
  id: string;
  url: string;
  events: string[];
  is_active: boolean;
  last_delivery_at: string | null;
  failure_count: number;
}

interface Incoming {
  id: string;
  name: string;
  token_hint: string;
  is_active: boolean;
  last_received_at: string | null;
  received_count: number;
  last_error: string | null;
}

async function getJson<T>(url: string, key: string): Promise<T[]> {
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  return res.ok ? ((data[key] as T[]) ?? []) : [];
}

function copy(text: string, done: string) {
  void navigator.clipboard?.writeText(text).then(() => toast.success(done));
}

export function IntegrationsSettings() {
  const t = useTranslations('Settings.integrations');
  const { canEditSettings } = useAuth();
  const access = useAccountAccess();
  const allowed = !access || hasFeature(access, 'api');
  const [outgoing, setOutgoing] = useState<Outgoing[] | null>(null);
  const [incoming, setIncoming] = useState<Incoming[] | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([
      getJson<Outgoing>('/api/integrations/webhooks', 'webhooks'),
      getJson<Incoming>('/api/integrations/inbound', 'inbound'),
    ]).then(([o, i]) => {
      if (!alive) return;
      setOutgoing(o);
      setIncoming(i);
    });
    return () => {
      alive = false;
    };
  }, []);

  async function reload() {
    const [o, i] = await Promise.all([
      getJson<Outgoing>('/api/integrations/webhooks', 'webhooks'),
      getJson<Incoming>('/api/integrations/inbound', 'inbound'),
    ]);
    setOutgoing(o);
    setIncoming(i);
  }

  async function call(url: string, method: string, body?: unknown): Promise<Record<string, unknown> | null> {
    const res = await fetch(url, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      toast.error((data.error as string) ?? t('failed'));
      return null;
    }
    return data;
  }

  return (
    <div className="space-y-4">
      <SettingsPanelHead title={t('title')} description={t('description')} />
      {!allowed ? (
        <Card>
          <CardContent className="flex items-center gap-3 py-6 text-sm text-muted-foreground">
            <Lock className="size-4" />
            {t('locked')}
          </CardContent>
        </Card>
      ) : (
        <>
          <IncomingCard
            list={incoming}
            canEdit={canEditSettings}
            onCreate={async (name, tagIds) => {
              const data = await call('/api/integrations/inbound', 'POST', { name, tag_ids: tagIds });
              if (data) void reload();
              return (data?.url as string) ?? null;
            }}
            onToggle={async (h) => {
              if (await call(`/api/integrations/inbound/${h.id}`, 'PATCH', { is_active: !h.is_active })) void reload();
            }}
            onDelete={async (h) => {
              if (!window.confirm(t('incoming.confirmDelete', { name: h.name }))) return;
              if (await call(`/api/integrations/inbound/${h.id}`, 'DELETE')) void reload();
            }}
          />
          <OutgoingCard
            list={outgoing}
            canEdit={canEditSettings}
            onCreate={async (url, events) => {
              const data = await call('/api/integrations/webhooks', 'POST', { url, events });
              if (data) void reload();
              return (data?.secret as string) ?? null;
            }}
            onToggle={async (w) => {
              if (await call(`/api/integrations/webhooks/${w.id}`, 'PATCH', { is_active: !w.is_active })) void reload();
            }}
            onTest={async (w) => {
              const data = await call(`/api/integrations/webhooks/${w.id}/test`, 'POST');
              if (data) {
                if (data.ok) toast.success(t('outgoing.testOk'));
                else toast.error(t('outgoing.testFailed'));
                void reload();
              }
            }}
            onDelete={async (w) => {
              if (!window.confirm(t('outgoing.confirmDelete'))) return;
              if (await call(`/api/integrations/webhooks/${w.id}`, 'DELETE')) void reload();
            }}
          />
          <Card>
            <CardContent className="space-y-3 p-4 text-sm">
              <p className="font-medium text-foreground">{t('guides.title')}</p>
              {(['sheetsToWhatsapp', 'leadToSheets', 'facebookLeads'] as const).map((g) => (
                <div key={g} className="space-y-1">
                  <p className="text-foreground">{t(`guides.${g}.title`)}</p>
                  <p className="text-muted-foreground">{t(`guides.${g}.steps`)}</p>
                </div>
              ))}
              <p className="text-xs text-muted-foreground">
                {t('guides.automations')}{' '}
                <Link href="/automations/new" className="text-primary underline-offset-2 hover:underline">
                  {t('guides.newAutomation')}
                </Link>
              </p>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function IncomingCard({
  list,
  canEdit,
  onCreate,
  onToggle,
  onDelete,
}: {
  list: Incoming[] | null;
  canEdit: boolean;
  onCreate: (name: string, tagIds: string[]) => Promise<string | null>;
  onToggle: (h: Incoming) => Promise<void>;
  onDelete: (h: Incoming) => Promise<void>;
}) {
  const t = useTranslations('Settings.integrations.incoming');
  const [name, setName] = useState('');
  const [tags, setTags] = useState<{ id: string; name: string }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [newUrl, setNewUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    createClient()
      .from('tags')
      .select('id, name')
      .order('name')
      .then(({ data }) => {
        if (alive) setTags((data as { id: string; name: string }[] | null) ?? []);
      });
    return () => {
      alive = false;
    };
  }, []);

  const example = JSON.stringify({ phone: '+919876543210', name: 'Asha Rao', email: 'asha@example.in', tags: ['Website lead'], city: 'Pune' }, null, 2);

  return (
    <Card>
      <CardContent className="space-y-4 p-4">
        <div>
          <p className="font-medium text-foreground">{t('title')}</p>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
        {list === null ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : list.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('none')}</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {list.map((h) => (
              <li key={h.id} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="text-foreground">
                    {h.name} <span className="font-mono text-xs text-muted-foreground">…{h.token_hint}</span>
                    {!h.is_active && <span className="ml-2 text-xs text-amber-400">{t('paused')}</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {h.last_received_at
                      ? t('stats', { count: h.received_count, time: new Date(h.last_received_at).toLocaleString() })
                      : t('noLeads')}
                  </p>
                  {h.last_error && <p className="text-xs text-red-400">{h.last_error}</p>}
                </div>
                {canEdit && (
                  <div className="flex shrink-0 gap-1">
                    <Button size="icon" variant="ghost" onClick={() => void onToggle(h)} aria-label={h.is_active ? t('pause') : t('resume')}>
                      {h.is_active ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                    </Button>
                    <Button size="icon" variant="ghost" className="hover:text-red-400" onClick={() => void onDelete(h)} aria-label={t('delete')}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {newUrl && (
          <div className="space-y-2 rounded-md border border-emerald-600/40 bg-emerald-950/20 p-3 text-sm">
            <p className="font-medium text-emerald-300">{t('created')}</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{newUrl}</code>
              <Button size="sm" variant="outline" onClick={() => copy(newUrl, t('copied'))}>
                <Copy className="size-3.5" />
                {t('copy')}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t('createdHint')}</p>
            <pre className="overflow-x-auto rounded bg-muted p-2 text-[11px] text-muted-foreground">{example}</pre>
          </div>
        )}

        {canEdit && (
          <div className="space-y-2 border-t border-border pt-3">
            <div className="flex gap-2">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('namePlaceholder')} maxLength={100} />
              <Button
                disabled={!name.trim() || busy}
                onClick={async () => {
                  setBusy(true);
                  const url = await onCreate(name.trim(), picked);
                  setBusy(false);
                  if (url) {
                    setNewUrl(url);
                    setName('');
                    setPicked([]);
                  }
                }}
              >
                {busy && <Loader2 className="size-4 animate-spin" />}
                {t('create')}
              </Button>
            </div>
            {tags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-muted-foreground">{t('autoTags')}</span>
                {tags.map((tg) => {
                  const on = picked.includes(tg.id);
                  return (
                    <button
                      key={tg.id}
                      type="button"
                      onClick={() => setPicked(on ? picked.filter((x) => x !== tg.id) : [...picked, tg.id])}
                      className={`rounded-full border px-2 py-0.5 text-xs ${on ? 'border-primary bg-primary/15 text-primary' : 'border-border text-muted-foreground'}`}
                    >
                      {tg.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function OutgoingCard({
  list,
  canEdit,
  onCreate,
  onToggle,
  onTest,
  onDelete,
}: {
  list: Outgoing[] | null;
  canEdit: boolean;
  onCreate: (url: string, events: WebhookEvent[]) => Promise<string | null>;
  onToggle: (w: Outgoing) => Promise<void>;
  onTest: (w: Outgoing) => Promise<void>;
  onDelete: (w: Outgoing) => Promise<void>;
}) {
  const t = useTranslations('Settings.integrations.outgoing');
  const tEv = useTranslations('Settings.integrations.events');
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<WebhookEvent[]>(['contact.created', 'form.submitted']);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);

  return (
    <Card>
      <CardContent className="space-y-4 p-4">
        <div>
          <p className="font-medium text-foreground">{t('title')}</p>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
        {list === null ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : list.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('none')}</p>
        ) : (
          <ul className="divide-y divide-border text-sm">
            {list.map((w) => (
              <li key={w.id} className="flex items-start justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-foreground">{w.url}</p>
                  <p className="text-xs text-muted-foreground">{w.events.map((e) => tEv(e.replace('.', '_'))).join(' · ')}</p>
                  <p className="text-xs text-muted-foreground">
                    {!w.is_active ? (
                      <span className="text-amber-400">{w.failure_count > 0 ? t('autoDisabled') : t('paused')}</span>
                    ) : w.failure_count > 0 ? (
                      <span className="flex items-center gap-1 text-red-400">
                        <AlertCircle className="size-3" />
                        {t('failing', { count: w.failure_count })}
                      </span>
                    ) : w.last_delivery_at ? (
                      t('lastDelivery', { time: new Date(w.last_delivery_at).toLocaleString() })
                    ) : (
                      t('noDeliveries')
                    )}
                  </p>
                </div>
                {canEdit && (
                  <div className="flex shrink-0 gap-1">
                    <Button size="icon" variant="ghost" onClick={() => void onTest(w)} aria-label={t('test')} title={t('test')}>
                      <Send className="size-3.5" />
                    </Button>
                    <Button size="icon" variant="ghost" onClick={() => void onToggle(w)} aria-label={w.is_active ? t('pause') : t('resume')}>
                      {w.is_active ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                    </Button>
                    <Button size="icon" variant="ghost" className="hover:text-red-400" onClick={() => void onDelete(w)} aria-label={t('delete')}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {secret && (
          <div className="space-y-2 rounded-md border border-emerald-600/40 bg-emerald-950/20 p-3 text-sm">
            <p className="font-medium text-emerald-300">{t('created')}</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{secret}</code>
              <Button size="sm" variant="outline" onClick={() => copy(secret, t('copied'))}>
                <Copy className="size-3.5" />
                {t('copy')}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t('secretHint')}</p>
          </div>
        )}

        {canEdit && (
          <div className="space-y-2 border-t border-border pt-3">
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t('urlPlaceholder')} />
            <div className="flex flex-wrap gap-1.5">
              {WEBHOOK_EVENTS.map((e) => {
                const on = events.includes(e);
                return (
                  <button
                    key={e}
                    type="button"
                    onClick={() => setEvents(on ? events.filter((x) => x !== e) : [...events, e])}
                    className={`rounded-full border px-2 py-0.5 text-xs ${on ? 'border-primary bg-primary/15 text-primary' : 'border-border text-muted-foreground'}`}
                  >
                    {tEv(e.replace('.', '_'))}
                  </button>
                );
              })}
            </div>
            <Button
              disabled={!url.trim() || events.length === 0 || busy}
              onClick={async () => {
                setBusy(true);
                const s = await onCreate(url.trim(), events);
                setBusy(false);
                if (s) {
                  setSecret(s);
                  setUrl('');
                }
              }}
            >
              {busy && <Loader2 className="size-4 animate-spin" />}
              {t('create')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

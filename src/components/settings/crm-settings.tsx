'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Loader2, Lock, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { SettingsPanelHead } from './settings-panel-head';
import { useAuth } from '@/hooks/use-auth';
import { useAccountAccess } from '@/components/layout/platform-access-gate';
import { hasFeature } from '@/lib/platform/access';
import type { CrmProvider } from '@/lib/crm/types';

interface Connection {
  id: string;
  provider: CrmProvider;
  display_name: string;
  settings: { zoho_module?: string };
  status: string;
  last_sync_at: string | null;
  last_error: string | null;
  synced_count: number;
  pending: number;
}

const SELECT_CLASS = 'h-9 w-full rounded-md border border-input bg-background px-3 text-sm';

const FIELDS: Record<CrmProvider, { key: string; secret?: boolean }[]> = {
  hubspot: [{ key: 'token', secret: true }],
  zoho: [{ key: 'clientId' }, { key: 'clientSecret', secret: true }, { key: 'code', secret: true }],
  leadsquared: [{ key: 'host' }, { key: 'accessKey' }, { key: 'secretKey', secret: true }],
};

async function load(): Promise<Connection[]> {
  const res = await fetch('/api/integrations/crm', { cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  return res.ok ? (data.connections ?? []) : [];
}

export function CrmSettings() {
  const t = useTranslations('Settings.crm');
  const { canEditSettings } = useAuth();
  const access = useAccountAccess();
  const allowed = !access || hasFeature(access, 'crm_integrations');
  const [list, setList] = useState<Connection[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    load().then((l) => {
      if (alive) setList(l);
    });
    return () => {
      alive = false;
    };
  }, []);

  async function call(url: string, method: string, body?: unknown) {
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
        (['hubspot', 'zoho', 'leadsquared'] as const).map((p) => {
          const conn = list?.find((c) => c.provider === p) ?? null;
          return (
            <ProviderCard
              key={p}
              provider={p}
              conn={conn}
              loading={list === null}
              canEdit={canEditSettings}
              busy={busy === p}
              onConnect={async (values) => {
                setBusy(p);
                const data = await call('/api/integrations/crm', 'POST', { provider: p, ...values });
                setBusy(null);
                if (data) {
                  toast.success(t('connected'));
                  setList(await load());
                  return true;
                }
                return false;
              }}
              onSync={async (c) => {
                const data = await call(`/api/integrations/crm/${c.id}/sync`, 'POST');
                if (data) {
                  toast.success(t('syncQueued', { count: Number(data.queued ?? 0) }));
                  setList(await load());
                }
              }}
              onModule={async (c, zohoModule) => {
                if (await call(`/api/integrations/crm/${c.id}`, 'PATCH', { zoho_module: zohoModule })) setList(await load());
              }}
              onDisconnect={async (c) => {
                if (!window.confirm(t('confirmDisconnect', { name: t(`${p}.name`) }))) return;
                if (await call(`/api/integrations/crm/${c.id}`, 'DELETE')) setList(await load());
              }}
            />
          );
        })
      )}
      {allowed && (
        <Card>
          <CardContent className="space-y-1 p-4 text-sm">
            <p className="font-medium text-foreground">{t('whatSyncs.title')}</p>
            <p className="text-muted-foreground">{t('whatSyncs.body')}</p>
            <p className="text-muted-foreground">{t('whatSyncs.back')}</p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ProviderCard({
  provider,
  conn,
  loading,
  canEdit,
  busy,
  onConnect,
  onSync,
  onModule,
  onDisconnect,
}: {
  provider: CrmProvider;
  conn: Connection | null;
  loading: boolean;
  canEdit: boolean;
  busy: boolean;
  onConnect: (values: Record<string, string>) => Promise<boolean>;
  onSync: (c: Connection) => Promise<void>;
  onModule: (c: Connection, module: string) => Promise<void>;
  onDisconnect: (c: Connection) => Promise<void>;
}) {
  const t = useTranslations('Settings.crm');
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>(
    provider === 'zoho' ? { dc: 'in', zoho_module: 'Leads' } : provider === 'leadsquared' ? { host: 'api-in21.leadsquared.com' } : {},
  );

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-medium text-foreground">{t(`${provider}.name`)}</p>
            <p className="text-sm text-muted-foreground">{t(`${provider}.tagline`)}</p>
          </div>
          {loading ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : conn ? (
            <span className={`text-xs ${conn.status === 'error' ? 'text-red-400' : 'text-emerald-400'}`}>
              {conn.status === 'error' ? t('statusError') : t('statusActive')}
            </span>
          ) : null}
        </div>

        {conn && (
          <div className="space-y-2 text-sm">
            <p className="text-muted-foreground">
              {conn.display_name} ·{' '}
              {conn.last_sync_at
                ? t('stats', { count: conn.synced_count, time: new Date(conn.last_sync_at).toLocaleString() })
                : t('notYet')}
              {conn.pending > 0 && <> · {t('pending', { count: conn.pending })}</>}
            </p>
            {conn.last_error && <p className="text-xs text-red-400">{conn.last_error}</p>}
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => void onSync(conn)}>
                  <RefreshCw className="size-3.5" />
                  {t('syncAll')}
                </Button>
                {provider === 'zoho' && (
                  <select
                    value={conn.settings.zoho_module ?? 'Leads'}
                    onChange={(e) => void onModule(conn, e.target.value)}
                    className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                    aria-label={t('zoho.module')}
                  >
                    <option value="Leads">{t('zoho.leads')}</option>
                    <option value="Contacts">{t('zoho.contacts')}</option>
                  </select>
                )}
                <Button size="sm" variant="outline" onClick={() => setOpen(!open)}>
                  {t('reconnect')}
                </Button>
                <Button size="sm" variant="ghost" className="hover:text-red-400" onClick={() => void onDisconnect(conn)}>
                  <Trash2 className="size-3.5" />
                  {t('disconnect')}
                </Button>
              </div>
            )}
          </div>
        )}

        {canEdit && !conn && !open && !loading && (
          <Button size="sm" onClick={() => setOpen(true)}>
            {t('connect')}
          </Button>
        )}

        {canEdit && open && (
          <div className="space-y-2 border-t border-border pt-3">
            <p className="whitespace-pre-line text-xs text-muted-foreground">{t(`${provider}.steps`)}</p>
            {provider === 'zoho' && (
              <div className="grid gap-2 sm:grid-cols-2">
                <select
                  value={values.dc}
                  onChange={(e) => setValues({ ...values, dc: e.target.value })}
                  className={SELECT_CLASS}
                  aria-label={t('zoho.dc')}
                >
                  {(['in', 'com', 'eu', 'au'] as const).map((dc) => (
                    <option key={dc} value={dc}>
                      {t(`zoho.dcs.${dc}`)}
                    </option>
                  ))}
                </select>
                <select
                  value={values.zoho_module}
                  onChange={(e) => setValues({ ...values, zoho_module: e.target.value })}
                  className={SELECT_CLASS}
                  aria-label={t('zoho.module')}
                >
                  <option value="Leads">{t('zoho.leads')}</option>
                  <option value="Contacts">{t('zoho.contacts')}</option>
                </select>
              </div>
            )}
            {FIELDS[provider].map((f) => (
              <Input
                key={f.key}
                type={f.secret ? 'password' : 'text'}
                autoComplete="off"
                value={values[f.key] ?? ''}
                onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                placeholder={t(`${provider}.fields.${f.key}`)}
              />
            ))}
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={busy}
                onClick={async () => {
                  if (await onConnect(values)) {
                    setOpen(false);
                    setValues((v) => Object.fromEntries(Object.entries(v).filter(([k]) => ['dc', 'zoho_module', 'host'].includes(k))));
                  }
                }}
              >
                {busy && <Loader2 className="size-4 animate-spin" />}
                {t('save')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
                {t('cancel')}
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

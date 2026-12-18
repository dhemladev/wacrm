'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { AlertCircle, CheckCircle2, Loader2, Lock } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { SettingsPanelHead } from './settings-panel-head';
import { useAuth } from '@/hooks/use-auth';
import { useAccountAccess } from '@/components/layout/platform-access-gate';
import { hasFeature } from '@/lib/platform/access';
import { createClient } from '@/lib/supabase/client';

interface AdSettings {
  enabled: boolean;
  dataset_id: string | null;
  send_lead: boolean;
  qualified_stage_ids: string[];
  send_purchase: boolean;
  send_store_orders: boolean;
  last_error: string | null;
  last_sent_at: string | null;
}

interface AdEvent {
  id: string;
  event_name: string;
  value: number | null;
  currency: string | null;
  status: 'pending' | 'sent' | 'failed' | 'skipped';
  last_error: string | null;
  created_at: string;
  contact: { name: string | null; phone: string | null } | null;
}

interface Stage {
  id: string;
  name: string;
  pipeline: { name: string } | null;
}

const DEFAULTS: AdSettings = {
  enabled: false,
  dataset_id: null,
  send_lead: true,
  qualified_stage_ids: [],
  send_purchase: true,
  send_store_orders: false,
  last_error: null,
  last_sent_at: null,
};

async function fetchState(): Promise<{ settings: AdSettings; events: AdEvent[] }> {
  const res = await fetch('/api/ads/settings', { cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  return { settings: { ...DEFAULTS, ...(data.settings ?? {}) }, events: data.events ?? [] };
}

export function AdsSettings() {
  const t = useTranslations('Settings.ads');
  const { canEditSettings } = useAuth();
  const access = useAccountAccess();
  const allowed = !access || hasFeature(access, 'ad_conversions');
  const [state, setState] = useState<{ settings: AdSettings; events: AdEvent[] } | null>(null);
  const [stages, setStages] = useState<Stage[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchState().then((s) => {
      if (alive) setState(s);
    });
    createClient()
      .from('pipeline_stages')
      .select('id, name, pipeline:pipelines(name)')
      .order('position')
      .then(({ data }) => {
        if (alive) setStages((data as unknown as Stage[] | null) ?? []);
      });
    return () => {
      alive = false;
    };
  }, []);

  async function save(patch: Partial<AdSettings>) {
    setSaving(true);
    try {
      const res = await fetch('/api/ads/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? t('saveFailed'));
      setState((s) => ({ settings: { ...DEFAULTS, ...data.settings }, events: s?.events ?? [] }));
      toast.success(t('saved'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const s = state?.settings ?? DEFAULTS;
  const disabled = !canEditSettings || saving || !allowed;

  return (
    <div className="space-y-4">
      <SettingsPanelHead title={t('title')} description={t('description')} />

      <Card>
        <CardContent className="space-y-1 p-4 text-sm text-muted-foreground">
          <p className="font-medium text-foreground">{t('reportTitle')}</p>
          <p>{t('reportBody')}</p>
        </CardContent>
      </Card>

      {!allowed ? (
        <Card>
          <CardContent className="flex items-center gap-3 py-6 text-sm text-muted-foreground">
            <Lock className="size-4" />
            {t('locked')}
          </CardContent>
        </Card>
      ) : state === null ? (
        <div className="flex justify-center py-10">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          <Card>
            <CardContent className="space-y-4 p-4">
              <label className="flex items-start justify-between gap-4">
                <span>
                  <span className="block font-medium text-foreground">{t('enable')}</span>
                  <span className="block text-sm text-muted-foreground">{t('enableHint')}</span>
                </span>
                <Switch checked={s.enabled} disabled={disabled} onCheckedChange={(v) => void save({ enabled: v })} />
              </label>

              {s.last_error ? (
                <p className="flex gap-2 rounded-md border border-red-700/40 bg-red-950/30 p-2 text-xs text-red-300">
                  <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                  {s.last_error}
                </p>
              ) : s.last_sent_at ? (
                <p className="flex items-center gap-1.5 text-xs text-emerald-400">
                  <CheckCircle2 className="size-3.5" />
                  {t('lastSent', { time: new Date(s.last_sent_at).toLocaleString() })}
                </p>
              ) : null}

              <div className="space-y-3 border-t border-border pt-4">
                <p className="text-sm font-medium text-foreground">{t('whatToSend')}</p>
                <Toggle
                  label={t('lead')}
                  hint={t('leadHint')}
                  checked={s.send_lead}
                  disabled={disabled}
                  onChange={(v) => void save({ send_lead: v })}
                />
                <div className="space-y-1.5">
                  <p className="text-sm text-foreground">{t('qualified')}</p>
                  <p className="text-xs text-muted-foreground">{t('qualifiedHint')}</p>
                  {stages.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{t('noStages')}</p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {stages.map((st) => {
                        const on = s.qualified_stage_ids.includes(st.id);
                        return (
                          <button
                            key={st.id}
                            type="button"
                            disabled={disabled}
                            onClick={() =>
                              void save({
                                qualified_stage_ids: on
                                  ? s.qualified_stage_ids.filter((id) => id !== st.id)
                                  : [...s.qualified_stage_ids, st.id],
                              })
                            }
                            className={`rounded-full border px-2.5 py-1 text-xs ${
                              on ? 'border-primary bg-primary/15 text-primary' : 'border-border text-muted-foreground'
                            } disabled:opacity-60`}
                          >
                            {st.pipeline?.name ? `${st.pipeline.name} · ` : ''}
                            {st.name}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <Toggle
                  label={t('purchase')}
                  hint={t('purchaseHint')}
                  checked={s.send_purchase}
                  disabled={disabled}
                  onChange={(v) => void save({ send_purchase: v })}
                />
                <Toggle
                  label={t('storeOrders')}
                  hint={t('storeOrdersHint')}
                  checked={s.send_store_orders}
                  disabled={disabled}
                  onChange={(v) => void save({ send_store_orders: v })}
                />
              </div>
              {!canEditSettings && <p className="text-xs text-muted-foreground">{t('viewOnly')}</p>}
              <p className="text-xs text-muted-foreground">{t('permissionNote')}</p>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-4">
              <p className="mb-2 text-sm font-medium text-foreground">{t('recent')}</p>
              {state.events.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('noEvents')}</p>
              ) : (
                <ul className="divide-y divide-border text-sm">
                  {state.events.map((e) => (
                    <li key={e.id} className="flex items-start justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <p className="text-foreground">
                          {t(`events.${e.event_name}`)}
                          {e.value ? ` · ${e.currency ?? ''} ${e.value}` : ''}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {e.contact?.name || e.contact?.phone || '—'} · {new Date(e.created_at).toLocaleString()}
                        </p>
                        {e.last_error && e.status !== 'sent' && (
                          <p className="text-xs text-red-400">{e.last_error}</p>
                        )}
                      </div>
                      <span className="shrink-0 text-xs text-muted-foreground">{t(`status.${e.status}`)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-start justify-between gap-4">
      <span>
        <span className="block text-sm text-foreground">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </label>
  );
}

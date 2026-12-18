'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { AlertCircle, ExternalLink, Loader2, Lock, ShoppingBag, Store, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SettingsPanelHead } from './settings-panel-head';
import { useAuth } from '@/hooks/use-auth';
import { useAccountAccess } from '@/components/layout/platform-access-gate';
import { hasFeature } from '@/lib/platform/access';
import { STORE_RECIPES } from '@/lib/automations/templates';
import { commerceGuideUrl } from '@/lib/commerce/guides';

interface RecentOrder {
  id: string;
  number: string;
  customer_name: string | null;
  total: number;
  currency: string;
  is_cod: boolean;
  cancelled: boolean;
  last_notified: Record<string, string>;
  created_at: string;
}

interface Connection {
  id: string;
  provider: 'shopify' | 'woocommerce';
  store_url: string;
  display_name: string;
  settings: { abandoned_cart_minutes?: number };
  status: string;
  last_event_at: string | null;
  last_error: string | null;
  recent_orders: RecentOrder[];
}

const DELAYS = [30, 60, 120, 240, 720, 1440];

async function fetchConnections(): Promise<Connection[]> {
  const res = await fetch('/api/commerce/connections');
  const data = await res.json().catch(() => ({}));
  return res.ok ? (data.connections ?? []) : [];
}

/**
 * Settings → Store integrations (Telesure R3). Connect Shopify or
 * WooCommerce; order updates and abandoned carts then fire the store
 * automation triggers, which send the client's approved templates.
 */
export function StoreIntegrations() {
  const t = useTranslations('Settings.store');
  const tRecipes = useTranslations('StarterAutomations');
  const { canEditSettings } = useAuth();
  const access = useAccountAccess();
  const allowed = !access || hasFeature(access, 'store_integrations');

  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [form, setForm] = useState<'shopify' | 'woocommerce' | null>(null);

  const load = useCallback(async () => {
    setConnections(await fetchConnections());
  }, []);

  useEffect(() => {
    let alive = true;
    fetchConnections().then((list) => {
      if (alive) setConnections(list);
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <section className="animate-in fade-in-50 space-y-4 duration-200">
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
          {connections === null ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {t('loading')}
            </div>
          ) : (
            connections.map((c) => (
              <ConnectionCard key={c.id} connection={c} canEdit={canEditSettings} onChanged={load} />
            ))
          )}

          {canEditSettings ? (
            form ? (
              <ConnectForm
                provider={form}
                onCancel={() => setForm(null)}
                onConnected={async () => {
                  setForm(null);
                  await load();
                }}
              />
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setForm('shopify')}>
                  <ShoppingBag className="size-4" />
                  {t('connectShopify')}
                </Button>
                <Button variant="outline" onClick={() => setForm('woocommerce')}>
                  <Store className="size-4" />
                  {t('connectWoo')}
                </Button>
              </div>
            )
          ) : (
            <p className="text-xs text-muted-foreground">{t('viewOnly')}</p>
          )}

          {connections && connections.length > 0 && (
            <Card>
              <CardContent className="space-y-3 py-4">
                <div>
                  <p className="text-sm font-medium text-foreground">{t('setupTitle')}</p>
                  <p className="text-xs text-muted-foreground">{t('setupHint')}</p>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {STORE_RECIPES.map((slug) => (
                    <Link
                      key={slug}
                      href={`/automations/new?template=${slug}`}
                      className="rounded-lg border border-border p-3 text-left transition-colors hover:border-primary/50"
                    >
                      <p className="text-sm font-medium text-foreground">{tRecipes(`${slug}.name`)}</p>
                      <p className="text-xs text-muted-foreground">{tRecipes(`${slug}.description`)}</p>
                    </Link>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </section>
  );
}

function ConnectionCard({
  connection: c,
  canEdit,
  onChanged,
}: {
  connection: Connection;
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const t = useTranslations('Settings.store');
  const [busy, setBusy] = useState(false);
  const delay = c.settings?.abandoned_cart_minutes ?? 60;

  async function saveDelay(minutes: number) {
    const res = await fetch(`/api/commerce/connections/${c.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ abandoned_cart_minutes: minutes }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) toast.error(data.error ?? t('saveFailed'));
    else {
      toast.success(t('saved'));
      await onChanged();
    }
  }

  async function disconnect() {
    if (!window.confirm(t('disconnectConfirm', { name: c.display_name }))) return;
    setBusy(true);
    const res = await fetch(`/api/commerce/connections/${c.id}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) toast.error(data.error ?? t('disconnectFailed'));
    else {
      toast.success(t('disconnected', { name: c.display_name }));
      await onChanged();
    }
  }

  return (
    <Card>
      <CardContent className="space-y-3 py-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
              {c.provider === 'shopify' ? <ShoppingBag className="size-4" /> : <Store className="size-4" />}
              {c.display_name}
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase text-muted-foreground">
                {c.provider === 'shopify' ? 'Shopify' : 'WooCommerce'}
              </span>
            </p>
            <a
              href={c.store_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline"
            >
              {c.store_url}
              <ExternalLink className="size-3" />
            </a>
            <p className="mt-1 text-xs text-muted-foreground">
              {c.last_event_at
                ? t('lastEvent', { time: new Date(c.last_event_at).toLocaleString() })
                : t('noEvents')}
            </p>
          </div>
          {canEdit && (
            <Button variant="outline" size="sm" onClick={disconnect} disabled={busy} className="text-red-400">
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
              {t('disconnect')}
            </Button>
          )}
        </div>

        {c.last_error && (
          <p className="flex items-start gap-1.5 text-xs text-red-400">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            {c.last_error}
          </p>
        )}

        {c.provider === 'shopify' ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Label className="text-xs text-muted-foreground">{t('abandonedDelay')}</Label>
            <select
              value={delay}
              disabled={!canEdit}
              onChange={(e) => void saveDelay(Number(e.target.value))}
              className="h-7 rounded-md border border-border bg-muted px-2 text-xs text-foreground"
            >
              {[...new Set([...DELAYS, delay])].sort((a, b) => a - b).map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? t('minutes', { n: m }) : t('hours', { n: m / 60 })}
                </option>
              ))}
            </select>
            <span className="text-muted-foreground">{t('abandonedHint')}</span>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{t('wooNoAbandoned')}</p>
        )}

        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">{t('recentOrders')}</p>
          {c.recent_orders.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('noOrders')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <tbody>
                  {c.recent_orders.map((o) => {
                    const sent = Object.keys(o.last_notified ?? {});
                    return (
                      <tr key={o.id} className="border-t border-border">
                        <td className="py-1.5 pr-2 font-medium text-foreground">{o.number}</td>
                        <td className="py-1.5 pr-2 text-muted-foreground">{o.customer_name ?? '—'}</td>
                        <td className="py-1.5 pr-2 text-foreground">
                          {Number(o.total).toLocaleString()} {o.currency}
                          {o.is_cod && (
                            <span className="ml-1.5 rounded bg-yellow-500/10 px-1 text-[10px] text-yellow-300">COD</span>
                          )}
                          {o.cancelled && (
                            <span className="ml-1.5 rounded bg-red-500/10 px-1 text-[10px] text-red-300">
                              {t('cancelled')}
                            </span>
                          )}
                        </td>
                        <td className="py-1.5 text-muted-foreground">
                          {sent.length > 0
                            ? t('sent', { list: sent.map((e) => t(`events.${e}`)).join(', ') })
                            : t('notSent')}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function ConnectForm({
  provider,
  onCancel,
  onConnected,
}: {
  provider: 'shopify' | 'woocommerce';
  onCancel: () => void;
  onConnected: () => Promise<void>;
}) {
  const t = useTranslations('Settings.store');
  const [values, setValues] = useState<Record<string, string>>({});
  const [legacy, setLegacy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [k]: e.target.value }));
  const field = 'bg-muted border-border text-foreground placeholder:text-muted-foreground';

  async function submit() {
    setBusy(true);
    setError(null);
    const payload =
      provider === 'shopify'
        ? legacy
          ? { provider, shop: values.shop, accessToken: values.accessToken, apiSecret: values.apiSecret }
          : { provider, shop: values.shop, clientId: values.clientId, clientSecret: values.clientSecret }
        : { provider, storeUrl: values.storeUrl, consumerKey: values.consumerKey, consumerSecret: values.consumerSecret };
    const res = await fetch('/api/commerce/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? t('connectFailed'));
      return;
    }
    toast.success(t('connected', { name: data.display_name ?? '' }));
    await onConnected();
  }

  const steps =
    provider === 'shopify'
      ? legacy
        ? ['legacy1', 'legacy2']
        : ['shopify1', 'shopify2', 'shopify3', 'shopify4', 'shopify5']
      : ['woo1', 'woo2', 'woo3'];

  return (
    <Card>
      <CardContent className="space-y-4 py-4">
        <p className="text-sm font-semibold text-foreground">
          {provider === 'shopify' ? t('connectShopify') : t('connectWoo')}
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
          {steps.map((s) => (
            <li key={s}>{t(`guide.${s}`)}</li>
          ))}
        </ol>
        <a
          href={commerceGuideUrl(provider)}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
        >
          {t('guideLink')}
          <ExternalLink className="size-3" />
        </a>

        <div className="grid gap-3 sm:grid-cols-2">
          {provider === 'shopify' ? (
            <>
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs text-muted-foreground">{t('fields.shop')}</Label>
                <Input value={values.shop ?? ''} onChange={set('shop')} placeholder="my-store.myshopify.com" className={field} />
              </div>
              {legacy ? (
                <>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">{t('fields.accessToken')}</Label>
                    <Input type="password" value={values.accessToken ?? ''} onChange={set('accessToken')} placeholder="shpat_…" className={field} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">{t('fields.apiSecret')}</Label>
                    <Input type="password" value={values.apiSecret ?? ''} onChange={set('apiSecret')} className={field} />
                  </div>
                </>
              ) : (
                <>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">{t('fields.clientId')}</Label>
                    <Input value={values.clientId ?? ''} onChange={set('clientId')} className={field} />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">{t('fields.clientSecret')}</Label>
                    <Input type="password" value={values.clientSecret ?? ''} onChange={set('clientSecret')} className={field} />
                  </div>
                </>
              )}
              <button
                type="button"
                onClick={() => setLegacy((v) => !v)}
                className="text-left text-xs text-primary hover:underline sm:col-span-2"
              >
                {legacy ? t('useNewApp') : t('useLegacyApp')}
              </button>
            </>
          ) : (
            <>
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs text-muted-foreground">{t('fields.storeUrl')}</Label>
                <Input value={values.storeUrl ?? ''} onChange={set('storeUrl')} placeholder="https://myshop.in" className={field} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">{t('fields.consumerKey')}</Label>
                <Input value={values.consumerKey ?? ''} onChange={set('consumerKey')} placeholder="ck_…" className={field} />
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">{t('fields.consumerSecret')}</Label>
                <Input type="password" value={values.consumerSecret ?? ''} onChange={set('consumerSecret')} placeholder="cs_…" className={field} />
              </div>
            </>
          )}
        </div>

        {error && (
          <p role="alert" className="flex items-start gap-1.5 rounded border border-red-700/40 bg-red-950/30 px-3 py-2 text-xs text-red-300">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            {error}
          </p>
        )}

        <div className="flex gap-2">
          <Button onClick={submit} disabled={busy}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            {busy ? t('connecting') : t('connect')}
          </Button>
          <Button variant="outline" onClick={onCancel} disabled={busy}>
            {t('cancel')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

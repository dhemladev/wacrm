'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Bell, BellOff, Loader2, Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { DEFAULT_PREFERENCES, type Preferences } from '@/lib/push/payload';

type DeviceState = 'checking' | 'unsupported' | 'ios-install' | 'off' | 'on' | 'blocked';

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function isIos(): boolean {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

/** Telesure R5: push notifications on this device + per-user switches. */
export function PushSettings() {
  const t = useTranslations('Settings.push');
  const { user } = useAuth();
  const [state, setState] = useState<DeviceState>('checking');
  const [busy, setBusy] = useState(false);
  const [prefs, setPrefs] = useState<Preferences>(DEFAULT_PREFERENCES);

  useEffect(() => {
    let alive = true;
    (async () => {
      let next: DeviceState;
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        next = isIos() && !isStandalone() ? 'ios-install' : 'unsupported';
      } else if (Notification.permission === 'denied') {
        next = 'blocked';
      } else {
        next = (await currentSubscription()) ? 'on' : 'off';
      }
      if (alive) setState(next);
    })().catch(() => alive && setState('unsupported'));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!user?.id) return;
    let alive = true;
    createClient()
      .from('notification_preferences')
      .select('new_message, assigned, sla, weekly_report')
      .eq('user_id', user.id)
      .maybeSingle()
      .then(({ data }) => {
        if (alive && data) setPrefs(data as Preferences);
      });
    return () => {
      alive = false;
    };
  }, [user?.id]);

  async function enable() {
    const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    if (!key) {
      toast.error(t('notConfigured'));
      return;
    }
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'blocked' : 'off');
        return;
      }
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) as BufferSource }));
      const res = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sub.toJSON()),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? t('failed'));
      setState('on');
      toast.success(t('enabled'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('failed'));
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    try {
      const sub = await currentSubscription();
      if (sub) {
        await fetch('/api/push/subscribe', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setState('off');
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    const res = await fetch('/api/push/test', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) toast.error(data.error ?? t('failed'));
    else if (!data.sent) toast.error(t('testNone'));
    else toast.success(t('testSent'));
  }

  async function setPref(key: keyof Preferences, value: boolean) {
    if (!user?.id) return;
    const next = { ...prefs, [key]: value };
    setPrefs(next);
    const { error } = await createClient()
      .from('notification_preferences')
      .upsert({ user_id: user.id, ...next, updated_at: new Date().toISOString() });
    if (error) toast.error(t('failed'));
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <Smartphone className="size-4" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {state === 'checking' && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
        {state === 'ios-install' && <p className="whitespace-pre-line text-muted-foreground">{t('iosInstall')}</p>}
        {state === 'unsupported' && <p className="text-muted-foreground">{t('unsupported')}</p>}
        {state === 'blocked' && <p className="text-amber-300">{t('blocked')}</p>}
        {(state === 'off' || state === 'on') && (
          <div className="flex flex-wrap items-center gap-2">
            {state === 'off' ? (
              <Button size="sm" onClick={() => void enable()} disabled={busy}>
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Bell className="size-4" />}
                {t('enable')}
              </Button>
            ) : (
              <>
                <span className="text-emerald-400">{t('onHere')}</span>
                <Button size="sm" variant="outline" onClick={() => void test()}>
                  {t('test')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => void disable()} disabled={busy}>
                  <BellOff className="size-4" />
                  {t('disable')}
                </Button>
              </>
            )}
          </div>
        )}
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-xs text-muted-foreground">{t('whatTitle')}</p>
          {(['new_message', 'assigned', 'sla', 'weekly_report'] as const).map((k) => (
            <label key={k} className="flex items-center justify-between gap-3">
              <span className="text-foreground">{t(`kinds.${k}`)}</span>
              <Switch checked={prefs[k]} onCheckedChange={(v) => void setPref(k, v)} />
            </label>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{t('installHint')}</p>
      </CardContent>
    </Card>
  );
}

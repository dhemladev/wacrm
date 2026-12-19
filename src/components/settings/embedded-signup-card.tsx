'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Loader2, PlugZap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface PublicConfig {
  enabled: boolean;
  /** Telesure R7: "I already use the WhatsApp Business app" is offered. */
  coexistence?: boolean;
  appId?: string;
  configId?: string;
  version?: string;
}

interface FbLoginResponse {
  authResponse?: { code?: string } | null;
  status?: string;
}
interface FbSdk {
  init(opts: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(cb: (r: FbLoginResponse) => void, opts: Record<string, unknown>): void;
}
declare global {
  interface Window {
    FB?: FbSdk;
    fbAsyncInit?: () => void;
  }
}

const SDK_URL = 'https://connect.facebook.net/en_US/sdk.js';

function loadSdk(appId: string, version: string): Promise<FbSdk> {
  return new Promise((resolve, reject) => {
    if (window.FB) {
      resolve(window.FB);
      return;
    }
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB!);
    };
    if (!document.querySelector(`script[src="${SDK_URL}"]`)) {
      const s = document.createElement('script');
      s.src = SDK_URL;
      s.async = true;
      s.defer = true;
      s.crossOrigin = 'anonymous';
      s.onerror = () => reject(new Error('sdk'));
      document.body.appendChild(s);
    }
  });
}

/**
 * Telesure R6: connect WhatsApp in a few clicks with Facebook (Meta
 * Embedded Signup). Renders nothing until Telesure switches it on.
 */
export function EmbeddedSignupCard({ onConnected }: { onConnected: () => void }) {
  const t = useTranslations('Settings.whatsapp.selfServe');
  const [cfg, setCfg] = useState<PublicConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const session = useRef<{ waba_id?: string; phone_number_id?: string; done?: boolean }>({});
  const coexMode = useRef(false);
  const [showCoexInfo, setShowCoexInfo] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await fetch('/api/whatsapp/embedded-signup', { cache: 'no-store' });
      if (alive && res.ok) setCfg(await res.json());
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Meta posts the chosen WABA and number (or where the user stopped).
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      let host = '';
      try {
        host = new URL(event.origin).hostname;
      } catch {
        return;
      }
      if (host !== 'facebook.com' && !host.endsWith('.facebook.com')) return;
      let data: { type?: string; event?: string; data?: Record<string, string> } | null = null;
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (data?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (data.event === 'FINISH' || data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
        session.current = { waba_id: data.data?.waba_id, phone_number_id: data.data?.phone_number_id, done: true };
      } else if (data.event === 'CANCEL') {
        session.current = { done: true };
        void fetch('/api/whatsapp/embedded-signup/attempt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'cancelled', step: data.data?.current_step ?? null }),
        });
      } else if (data.event === 'ERROR') {
        session.current = { done: true };
        void fetch('/api/whatsapp/embedded-signup/attempt', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'error', error: data.data?.error_message ?? null }),
        });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const finish = useCallback(
    async (code: string) => {
      // The session message can arrive just after the login callback.
      for (let i = 0; i < 20 && !session.current.done; i++) await new Promise((r) => setTimeout(r, 250));
      const { waba_id, phone_number_id } = session.current;
      const coexistence = coexMode.current;
      // Business-app onboarding may report only the account; the server finds the number.
      if (!waba_id || (!phone_number_id && !coexistence)) {
        setBusy(false);
        toast.error(t('notFinished'));
        return;
      }
      const res = await fetch('/api/whatsapp/embedded-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, waba_id, phone_number_id: phone_number_id ?? '', coexistence }),
      });
      const body = await res.json().catch(() => ({}));
      setBusy(false);
      if (!res.ok) {
        toast.error(body.error || t('failed'));
        return;
      }
      if (coexistence) {
        if (body.syncError) toast.warning(t('coexSyncProblem'));
        else toast.success(t('coexConnected', { phone: body.displayPhone ?? phone_number_id ?? '' }));
      } else if (body.registered) toast.success(t('connected', { phone: body.displayPhone ?? phone_number_id }));
      else toast.warning(t('connectedNotRegistered'));
      onConnected();
    },
    [onConnected, t],
  );

  async function start(coexistence = false) {
    if (!cfg?.appId || !cfg.configId) return;
    setBusy(true);
    session.current = {};
    coexMode.current = coexistence;
    let fb: FbSdk;
    try {
      fb = await loadSdk(cfg.appId, cfg.version ?? 'v21.0');
    } catch {
      setBusy(false);
      toast.error(t('sdkBlocked'));
      return;
    }
    fb.login(
      (response) => {
        const code = response.authResponse?.code;
        if (!code) {
          setBusy(false);
          return;
        }
        void finish(code);
      },
      {
        config_id: cfg.configId,
        response_type: 'code',
        override_default_response_type: true,
        extras: {
          setup: {},
          // Telesure R7: Meta's flow for numbers already on the WhatsApp Business app.
          featureType: coexistence ? 'whatsapp_business_app_onboarding' : '',
          sessionInfoVersion: '3',
        },
      },
    );
  }

  if (!cfg?.enabled) return null;

  return (
    <Card className="border-primary/40">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <PlugZap className="size-4 text-primary" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <Button onClick={() => void start()} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <PlugZap className="size-4" />}
          {busy ? t('connecting') : t('button')}
        </Button>
        {cfg.coexistence && (
          <div className="space-y-2 rounded-md border border-border p-3">
            <button type="button" className="text-left text-sm font-medium text-foreground underline-offset-2 hover:underline" onClick={() => setShowCoexInfo((v) => !v)}>
              {t('coexTitle')}
            </button>
            {showCoexInfo && (
              <>
                <p className="text-xs text-muted-foreground">{t('coexBody')}</p>
                <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                  <li>{t('coexLimitSpeed')}</li>
                  <li>{t('coexLimitFeatures')}</li>
                  <li>{t('coexLimitApp')}</li>
                  <li>{t('coexLimitHistory')}</li>
                </ul>
                <Button variant="outline" size="sm" onClick={() => void start(true)} disabled={busy}>
                  {t('coexButton')}
                </Button>
              </>
            )}
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t('hint')}</p>
      </CardContent>
    </Card>
  );
}

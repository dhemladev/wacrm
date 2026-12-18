'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Loader2, ShieldCheck, ShieldOff } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface Enrolment {
  factorId: string;
  qr: string;
  secret: string;
}

/** Telesure R5: authenticator-app 2FA, plus the owner's "require for everyone" switch. */
export function TwoFactorCard() {
  const t = useTranslations('Settings.twoFactor');
  const { isOwner, accountId } = useAuth();
  const setupRequested = useSearchParams().get('setup2fa') === '1';
  const [factorId, setFactorId] = useState<string | null | undefined>(undefined);
  const [enrol, setEnrol] = useState<Enrolment | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [required, setRequired] = useState<boolean | null>(null);

  const refresh = useCallback(async () => {
    const supabase = createClient();
    const { data } = await supabase.auth.mfa.listFactors();
    setFactorId(data?.totp?.find((f) => f.status === 'verified')?.id ?? null);
    if (accountId) {
      const { data: acct } = await supabase.from('accounts').select('require_2fa').eq('id', accountId).maybeSingle();
      setRequired(Boolean((acct as { require_2fa?: boolean } | null)?.require_2fa));
    }
  }, [accountId]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (alive) await refresh();
    })();
    return () => {
      alive = false;
    };
  }, [refresh]);

  async function start() {
    setBusy(true);
    const supabase = createClient();
    // Clear half-finished set-ups so a new QR code can be made.
    const { data: list } = await supabase.auth.mfa.listFactors();
    for (const f of list?.all ?? []) {
      if (f.status !== 'verified') await supabase.auth.mfa.unenroll({ factorId: f.id });
    }
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `WACRM ${Date.now()}` });
    setBusy(false);
    if (error || !data) {
      toast.error(error?.message ?? t('failed'));
      return;
    }
    setEnrol({ factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
  }

  async function confirm() {
    if (!enrol) return;
    setBusy(true);
    const { error } = await createClient().auth.mfa.challengeAndVerify({ factorId: enrol.factorId, code: code.replace(/\s/g, '') });
    setBusy(false);
    if (error) {
      toast.error(t('wrongCode'));
      return;
    }
    setEnrol(null);
    setCode('');
    toast.success(t('enabled'));
    await refresh();
  }

  async function remove() {
    if (!factorId || !window.confirm(t('confirmRemove'))) return;
    setBusy(true);
    const { error } = await createClient().auth.mfa.unenroll({ factorId });
    setBusy(false);
    if (error) {
      toast.error(error.message.includes('aal2') ? t('needsFreshCode') : error.message);
      return;
    }
    toast.success(t('removed'));
    await refresh();
  }

  async function setRequire(value: boolean) {
    if (!accountId) return;
    if (value && !factorId) {
      toast.error(t('ownerFirst'));
      return;
    }
    const { error } = await createClient().from('accounts').update({ require_2fa: value }).eq('id', accountId);
    if (error) toast.error(error.message);
    else setRequired(value);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <ShieldCheck className="size-4 text-primary" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {setupRequested && factorId === null && <p className="text-amber-300">{t('requiredNotice')}</p>}
        {factorId === undefined ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : factorId ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-emerald-400">{t('on')}</span>
            <Button size="sm" variant="ghost" onClick={() => void remove()} disabled={busy}>
              <ShieldOff className="size-4" />
              {t('remove')}
            </Button>
          </div>
        ) : enrol ? (
          <div className="space-y-3">
            <p className="text-muted-foreground">{t('scan')}</p>
            {/* Supabase returns the QR code as an SVG data URL. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={enrol.qr} alt={t('qrAlt')} className="size-44 rounded bg-white p-2" />
            <p className="text-xs text-muted-foreground">
              {t('manual')} <code className="break-all">{enrol.secret}</code>
            </p>
            <div className="flex gap-2">
              <Input
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={8}
                placeholder="123456"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className="w-36"
                aria-label={t('codeLabel')}
              />
              <Button onClick={() => void confirm()} disabled={busy || code.replace(/\s/g, '').length < 6}>
                {busy && <Loader2 className="size-4 animate-spin" />}
                {t('confirm')}
              </Button>
            </div>
          </div>
        ) : (
          <Button onClick={() => void start()} disabled={busy}>
            {busy && <Loader2 className="size-4 animate-spin" />}
            {t('setUp')}
          </Button>
        )}

        {isOwner && required !== null && (
          <label className="flex items-center justify-between gap-3 border-t border-border pt-3">
            <span>
              <span className="block text-foreground">{t('requireTitle')}</span>
              <span className="block text-xs text-muted-foreground">{t('requireHint')}</span>
            </span>
            <Switch checked={required} onCheckedChange={(v) => void setRequire(v)} />
          </label>
        )}
      </CardContent>
    </Card>
  );
}

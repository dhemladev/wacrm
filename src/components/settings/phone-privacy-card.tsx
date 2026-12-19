'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { EyeOff } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

/** Telesure R7: owners and admins choose whether agents see customer numbers. */
export function PhonePrivacyCard() {
  const t = useTranslations('Settings.phonePrivacy');
  const { accountId, canManageMembers } = useAuth();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    let alive = true;
    void createClient()
      .from('accounts')
      .select('hide_phone_numbers')
      .eq('id', accountId)
      .maybeSingle()
      .then(({ data }) => {
        if (alive) setOn(Boolean((data as { hide_phone_numbers?: boolean } | null)?.hide_phone_numbers));
      });
    return () => {
      alive = false;
    };
  }, [accountId]);

  async function change(value: boolean) {
    if (!accountId) return;
    setBusy(true);
    const { error } = await createClient().from('accounts').update({ hide_phone_numbers: value }).eq('id', accountId);
    setBusy(false);
    if (error) {
      toast.error(t('failed'));
      return;
    }
    setOn(value);
    toast.success(value ? t('turnedOn') : t('turnedOff'));
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <EyeOff className="size-4 text-primary" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <label className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
          <span className="text-foreground">{t('switch')}</span>
          <Switch checked={!!on} disabled={on === null || busy || !canManageMembers} onCheckedChange={(v) => void change(v)} />
        </label>
        <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
          <li>{t('who')}</li>
          <li>{t('what')}</li>
          <li>{t('limits')}</li>
        </ul>
        {!canManageMembers && <p className="text-xs text-muted-foreground">{t('adminsOnly')}</p>}
      </CardContent>
    </Card>
  );
}

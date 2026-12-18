'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CheckCircle2, ExternalLink, Loader2, Megaphone } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface MmStatus {
  status: string;
  checkedAt: string | null;
  sunset: string;
  daysLeft: number;
  stale?: boolean;
}

/** Telesure R5: Marketing Messages API onboarding status and guide. */
export function MarketingMessagesCard() {
  const t = useTranslations('Settings.whatsapp.mmApi');
  const [data, setData] = useState<MmStatus | null>(null);

  useEffect(() => {
    let alive = true;
    fetch('/api/whatsapp/marketing-messages', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (alive) setData(d);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  if (data?.status === 'NOT_CONNECTED') return null;
  const onboarded = data?.status === 'ONBOARDED';

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <Megaphone className="size-4" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!data ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : onboarded ? (
          <p className="flex items-center gap-2 text-emerald-400">
            <CheckCircle2 className="size-4" />
            {t('onboarded')}
          </p>
        ) : (
          <>
            <p className="text-amber-300">
              {data.status === 'ELIGIBLE' ? t('eligible') : t('notYet', { status: data.status })}
            </p>
            <p className="whitespace-pre-line text-muted-foreground">{t('steps')}</p>
            {data.daysLeft > 0 && <p className="text-xs text-muted-foreground">{t('deadline', { days: data.daysLeft })}</p>}
          </>
        )}
        <p className="text-xs text-muted-foreground">{t('howItWorks')}</p>
        {data?.stale && <p className="text-xs text-muted-foreground">{t('stale')}</p>}
        <a
          href="https://business.facebook.com/wa/manage/home/"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-primary hover:text-primary/80"
        >
          <ExternalLink className="size-3.5" />
          {t('openManager')}
        </a>
      </CardContent>
    </Card>
  );
}

'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { ListOrdered, Loader2, Plus } from 'lucide-react';
import { buttonVariants } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useCan } from '@/hooks/use-can';
import { cn } from '@/lib/utils';

interface Row {
  id: string;
  name: string;
  description: string | null;
  status: 'draft' | 'active' | 'paused';
  auto_enrol: boolean;
  steps: number;
  active: number;
  completed: number;
  stopped: number;
}

const STATUS_STYLE: Record<Row['status'], string> = {
  active: 'bg-emerald-500/15 text-emerald-400',
  paused: 'bg-amber-500/15 text-amber-400',
  draft: 'bg-muted text-muted-foreground',
};

/** Telesure R7: drip sequences list. */
export default function SequencesPage() {
  const t = useTranslations('Sequences');
  const viewOnly = useCan('view-only');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await fetch('/api/sequences', { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!alive) return;
      if (!res.ok) setError(body.error ?? t('loadFailed'));
      else setRows(body.sequences ?? []);
    })();
    return () => {
      alive = false;
    };
  }, [t]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        {!viewOnly && (
          <Link href="/sequences/new" className={buttonVariants({ size: 'sm' })}>
            <Plus className="size-4" />
            {t('new')}
          </Link>
        )}
      </div>

      {error && <p className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
      {!rows && !error && <Loader2 className="size-5 animate-spin text-muted-foreground" />}
      {rows && rows.length === 0 && (
        <Card>
          <CardContent className="space-y-2 py-10 text-center">
            <ListOrdered className="mx-auto size-8 text-primary" />
            <p className="font-medium text-foreground">{t('emptyTitle')}</p>
            <p className="mx-auto max-w-md text-sm text-muted-foreground">{t('emptyBody')}</p>
          </CardContent>
        </Card>
      )}
      {rows && rows.length > 0 && (
        <div className="grid gap-3 md:grid-cols-2">
          {rows.map((r) => (
            <Link key={r.id} href={`/sequences/${r.id}`} className="block">
              <Card className="h-full transition-colors hover:border-primary/40">
                <CardContent className="space-y-2 p-4">
                  <div className="flex items-center gap-2">
                    <p className="min-w-0 flex-1 truncate font-medium text-foreground">{r.name}</p>
                    <span className={cn('rounded px-2 py-0.5 text-xs', STATUS_STYLE[r.status])}>{t(`status.${r.status}`)}</span>
                  </div>
                  {r.description && <p className="line-clamp-2 text-sm text-muted-foreground">{r.description}</p>}
                  <p className="text-xs text-muted-foreground">
                    {t('summary', { steps: r.steps, active: r.active, completed: r.completed, stopped: r.stopped })}
                    {r.auto_enrol ? ` · ${t('autoEnrol')}` : ''}
                  </p>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

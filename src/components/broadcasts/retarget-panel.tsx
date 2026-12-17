'use client';

import Link from 'next/link';
import { Lock, Repeat } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  RETARGET_STATUSES,
  recipientStatusesFor,
  type RetargetStatus,
} from '@/lib/broadcast-audience';

/** Count the contacts each retarget group would reach. */
export function retargetCounts(
  recipients: readonly { status: string; contact_id: string | null }[],
): Record<RetargetStatus, number> {
  const counts = Object.fromEntries(RETARGET_STATUSES.map((s) => [s, 0])) as Record<
    RetargetStatus,
    number
  >;
  for (const s of RETARGET_STATUSES) {
    const wanted = new Set(recipientStatusesFor(s));
    const contacts = new Set<string>();
    for (const r of recipients) {
      if (r.contact_id && wanted.has(r.status)) contacts.add(r.contact_id);
    }
    counts[s] = contacts.size;
  }
  return counts;
}

/**
 * "Retarget" shortcuts on a broadcast's page: each opens a new
 * broadcast whose audience is one group of this broadcast's recipients.
 */
export function RetargetPanel({
  broadcastId,
  recipients,
  allowed,
}: {
  broadcastId: string;
  recipients: readonly { status: string; contact_id: string | null }[];
  allowed: boolean;
}) {
  const t = useTranslations('Broadcasts.detail');
  const tWho = useTranslations('Broadcasts.wizard.selectAudience.retarget');
  const counts = retargetCounts(recipients);

  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="mb-1 flex items-center gap-2">
        <Repeat className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-medium text-foreground">{t('retargetTitle')}</h3>
      </div>
      <p className="mb-3 text-xs text-muted-foreground">
        {allowed ? t('retargetHint') : t('retargetLocked')}
      </p>
      <div className="flex flex-wrap gap-2">
        {RETARGET_STATUSES.map((s) => {
          const count = counts[s];
          const label = `${tWho(s)} (${count.toLocaleString()})`;
          if (!allowed || count === 0) {
            return (
              <span
                key={s}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-3 py-1 text-xs text-muted-foreground opacity-60"
              >
                {!allowed && <Lock className="h-3 w-3" />}
                {label}
              </span>
            );
          }
          return (
            <Link
              key={s}
              href={`/broadcasts/new?retarget=${encodeURIComponent(broadcastId)}&status=${s}`}
              className="inline-flex items-center rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/20"
            >
              {label}
            </Link>
          );
        })}
      </div>
    </div>
  );
}

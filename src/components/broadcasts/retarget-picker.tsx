'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import {
  RETARGET_STATUSES,
  type AudienceConfig,
  type RetargetStatus,
} from '@/lib/broadcast-audience';

interface PastBroadcast {
  id: string;
  name: string;
  status: string;
  created_at: string;
  total_recipients: number | null;
}

/**
 * "Past broadcast" audience: pick an earlier broadcast and which of its
 * recipients to target (didn't read, read but didn't reply, …).
 */
export function RetargetPicker({
  audience,
  onUpdate,
}: {
  audience: AudienceConfig;
  onUpdate: (audience: AudienceConfig) => void;
}) {
  const t = useTranslations('Broadcasts.wizard.selectAudience');
  const [broadcasts, setBroadcasts] = useState<PastBroadcast[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    createClient()
      .from('broadcasts')
      .select('id, name, status, created_at, total_recipients')
      .not('status', 'in', '(draft,scheduled)')
      .gt('total_recipients', 0)
      .order('created_at', { ascending: false })
      .limit(200)
      .then(({ data }) => {
        if (!cancelled) setBroadcasts((data ?? []) as PastBroadcast[]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const status = audience.retargetStatus ?? 'not_read';

  return (
    <div className="space-y-3 rounded-xl border border-border bg-card/50 p-4">
      <p className="text-sm font-medium text-foreground">{t('pickBroadcast')}</p>
      {broadcasts === null ? (
        <Loader2 className="h-5 w-5 animate-spin text-primary" />
      ) : broadcasts.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('noPastBroadcasts')}</p>
      ) : (
        <>
          <select
            value={audience.broadcastId ?? ''}
            onChange={(e) =>
              onUpdate({
                ...audience,
                broadcastId: e.target.value || undefined,
                retargetStatus: status,
              })
            }
            className="h-9 w-full rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary"
          >
            <option value="">{t('selectBroadcast')}</option>
            {broadcasts.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} · {new Date(b.created_at).toLocaleDateString()} ·{' '}
                {t('broadcastRecipients', { count: b.total_recipients ?? 0 })}
              </option>
            ))}
          </select>

          <p className="pt-1 text-sm font-medium text-foreground">{t('retargetWho')}</p>
          <div className="flex flex-wrap gap-2">
            {RETARGET_STATUSES.map((s: RetargetStatus) => (
              <button
                key={s}
                type="button"
                onClick={() => onUpdate({ ...audience, retargetStatus: s })}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition-all ${
                  status === s
                    ? 'border-primary/30 bg-primary/10 text-primary'
                    : 'border-border bg-muted text-muted-foreground hover:border-border'
                }`}
              >
                {t(`retarget.${s}`)}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{t('retargetHint')}</p>
        </>
      )}
    </div>
  );
}

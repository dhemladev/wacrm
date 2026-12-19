'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';

/** Telesure R7: extend or end a client's free trial. */
export function TrialActions({ accountId, periodEnd }: { accountId: string; periodEnd: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function act(body: Record<string, unknown>) {
    if (body.action === 'end' && !window.confirm('End this trial now? The client will be asked to pick a paid plan.')) return;
    setBusy(true);
    setErr(null);
    const res = await fetch(`/api/admin/clients/${accountId}/trial`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) setErr(data.error ?? 'Could not save.');
    else router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-500/30 bg-sky-500/5 p-3 text-sm">
      <span className="flex-1 text-foreground">
        On a free trial{periodEnd ? ` until ${new Date(periodEnd).toLocaleDateString('en-IN', { dateStyle: 'medium' })}` : ''}.
      </span>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void act({ action: 'extend', days: 7 })}>
        Extend 7 days
      </Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void act({ action: 'end' })}>
        End trial
      </Button>
      {err && <span className="w-full text-xs text-red-400">{err}</span>}
    </div>
  );
}

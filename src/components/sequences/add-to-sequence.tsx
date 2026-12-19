'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ListOrdered, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Telesure R7: add the selected contacts to a drip sequence. */
export function AddToSequence({ contactIds, onDone }: { contactIds: string[]; onDone?: () => void }) {
  const t = useTranslations('Sequences');
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{ id: string; name: string; status: string }[] | null>(null);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);

  async function openPicker() {
    setOpen(true);
    if (list) return;
    const res = await fetch('/api/sequences', { cache: 'no-store' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast.error(body.error ?? t('loadFailed'));
      setOpen(false);
      return;
    }
    setList(((body.sequences ?? []) as { id: string; name: string; status: string }[]).filter((s) => s.status !== 'draft'));
  }

  async function add() {
    if (!pick) return;
    setBusy(true);
    const res = await fetch(`/api/sequences/${pick}/enroll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contact_ids: contactIds }) });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      toast.error(body.error ?? t('saveFailed'));
      return;
    }
    toast.success(t('enrolResult', { enrolled: body.enrolled ?? 0, already: body.alreadyIn ?? 0, opted: body.optedOut ?? 0 }));
    setOpen(false);
    onDone?.();
  }

  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => void openPicker()}>
        <ListOrdered className="size-4" />
        {t('bulkAdd')}
      </Button>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <select value={pick} onChange={(e) => setPick(e.target.value)} className="h-8 rounded-md border border-border bg-muted px-2 text-sm text-foreground">
        <option value="">{list ? t('bulkChoose') : '…'}</option>
        {(list ?? []).map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
            {s.status === 'paused' ? ` (${t('status.paused')})` : ''}
          </option>
        ))}
      </select>
      <Button size="sm" onClick={() => void add()} disabled={!pick || busy}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : null}
        {t('enrolNow')}
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
        ×
      </Button>
    </div>
  );
}

'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  SubscriptionFields,
  isoToDateInput,
  periodEndToIso,
  type SubscriptionFormState,
} from './subscription-fields';
import { CopyLink } from './copy-link';

interface Props {
  accountId: string;
  name: string;
  subscription: {
    plan_code: string | null;
    status: string;
    billing_mode: string;
    billing_cycle: string;
    period_end: string | null;
    credit_limit_paise: number;
    notes: string | null;
  } | null;
  plans: { code: string; name: string; is_active: boolean }[];
}

export function ClientEditor({ accountId, name: initialName, subscription, plans }: Props) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [sub, setSub] = useState<SubscriptionFormState>({
    plan_code: subscription?.plan_code ?? '',
    status: subscription?.status ?? 'pending',
    billing_mode: subscription?.billing_mode ?? 'byo_meta',
    billing_cycle: subscription?.billing_cycle ?? 'monthly',
    period_end: isoToDateInput(subscription?.period_end),
    credit_limit: subscription ? String((subscription.credit_limit_paise ?? 0) / 100) : '',
    notes: subscription?.notes ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [linkBusy, setLinkBusy] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/clients/${accountId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, ...sub, period_end: periodEndToIso(sub.period_end) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: 'error', text: data.error ?? `Request failed (${res.status})` });
        return;
      }
      setMessage({ kind: 'ok', text: 'Saved.' });
      router.refresh();
    } catch {
      setMessage({ kind: 'error', text: 'Network error. Try again.' });
    } finally {
      setBusy(false);
    }
  }

  async function makeLink() {
    setLinkBusy(true);
    setLink(null);
    try {
      const res = await fetch(`/api/admin/clients/${accountId}/access-link`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: 'error', text: data.error ?? `Request failed (${res.status})` });
        return;
      }
      setLink(data.url);
    } finally {
      setLinkBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={save} className="space-y-5 rounded-xl border border-border bg-card p-5">
        <div className="space-y-1.5">
          <Label htmlFor="client-name">Company name</Label>
          <Input id="client-name" value={name} onChange={(e) => setName(e.target.value)} className="bg-muted" />
        </div>
        <SubscriptionFields value={sub} onChange={setSub} plans={plans} />
        <div className="flex items-center justify-end gap-3">
          {message && (
            <span className={message.kind === 'ok' ? 'text-sm text-emerald-400' : 'text-sm text-red-400'}>
              {message.text}
            </span>
          )}
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      </form>

      <div className="space-y-3 rounded-xl border border-border bg-card p-5">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Owner sign-in link</h2>
          <p className="text-sm text-muted-foreground">
            A one-time link for the owner to set a new password, e.g. if the first one expired. Valid for 1 hour.
          </p>
        </div>
        {link ? (
          <CopyLink url={link} />
        ) : (
          <Button type="button" variant="outline" onClick={makeLink} disabled={linkBusy}>
            {linkBusy ? 'Creating…' : 'Create sign-in link'}
          </Button>
        )}
      </div>
    </div>
  );
}

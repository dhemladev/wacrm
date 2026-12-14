'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  SubscriptionFields,
  periodEndToIso,
  type SubscriptionFormState,
} from './subscription-fields';
import { CopyLink } from './copy-link';

export function NewClientForm({ plans }: { plans: { code: string; name: string; is_active: boolean }[] }) {
  const [company, setCompany] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [sub, setSub] = useState<SubscriptionFormState>({
    plan_code: plans.find((p) => p.is_active)?.code ?? '',
    status: 'trialing',
    billing_mode: 'byo_meta',
    billing_cycle: 'monthly',
    period_end: '',
    credit_limit: '',
    notes: '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ account_id: string; invite_url: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/clients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company_name: company,
          owner_name: ownerName,
          owner_email: ownerEmail,
          ...sub,
          period_end: periodEndToIso(sub.period_end),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? `Request failed (${res.status})`);
        return;
      }
      setCreated(data);
    } catch {
      setError('Network error. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <div className="space-y-4 rounded-xl border border-border bg-card p-5">
        <h2 className="text-lg font-semibold text-foreground">Client created</h2>
        <p className="text-sm text-muted-foreground">
          Send this link to <span className="font-medium text-foreground">{ownerEmail}</span>. It lets them set a
          password and sign in. It works once and expires after 1 hour (Supabase&apos;s link lifetime); you can make a new one from the client page.
        </p>
        <CopyLink url={created.invite_url} />
        <div className="flex gap-3 text-sm">
          <Link href={`/admin/clients/${created.account_id}`} className="text-primary hover:underline">
            Open client
          </Link>
          <Link href="/admin/clients" className="text-muted-foreground hover:underline">
            Back to clients
          </Link>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-6 rounded-xl border border-border bg-card p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="company">Company name</Label>
          <Input id="company" value={company} onChange={(e) => setCompany(e.target.value)} required className="bg-muted" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="owner-name">Owner name</Label>
          <Input id="owner-name" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} className="bg-muted" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="owner-email">Owner email</Label>
          <Input
            id="owner-email"
            type="email"
            value={ownerEmail}
            onChange={(e) => setOwnerEmail(e.target.value)}
            required
            className="bg-muted"
          />
        </div>
      </div>
      <SubscriptionFields value={sub} onChange={setSub} plans={plans} />
      {error && <p className="text-sm text-red-400">{error}</p>}
      <div className="flex justify-end gap-2">
        <Link href="/admin/clients" className="px-3 py-2 text-sm text-muted-foreground hover:underline">
          Cancel
        </Link>
        <Button type="submit" disabled={busy}>
          {busy ? 'Creating…' : 'Create client'}
        </Button>
      </div>
    </form>
  );
}

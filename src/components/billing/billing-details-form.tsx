'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { GST_STATES, parseBillingProfile } from '@/lib/platform/gst';

const SELECT =
  'h-9 w-full rounded-md border border-border bg-muted px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring/50';

/** Client's billing details for GST invoices (owner/admin can edit). */
export function BillingDetailsForm() {
  const { account, accountRole } = useAuth();
  const canEdit = accountRole === 'owner' || accountRole === 'admin';
  const [values, setValues] = useState({ legal_name: '', gstin: '', address: '', state_code: '', email: '' });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof values, v: string) => setValues((prev) => ({ ...prev, [k]: v }));

  useEffect(() => {
    if (!account?.id) return;
    createClient()
      .from('account_billing_profiles')
      .select('legal_name, gstin, address, state_code, email')
      .eq('account_id', account.id)
      .maybeSingle()
      .then(({ data }) => {
        setValues({
          legal_name: data?.legal_name ?? account.name ?? '',
          gstin: data?.gstin ?? '',
          address: data?.address ?? '',
          state_code: data?.state_code ?? '',
          email: data?.email ?? '',
        });
        setLoaded(true);
      });
  }, [account?.id, account?.name]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!account?.id) return;
    const parsed = parseBillingProfile(values);
    if (!parsed.ok) {
      toast.error(parsed.error);
      return;
    }
    setBusy(true);
    const { error } = await createClient()
      .from('account_billing_profiles')
      .upsert({ account_id: account.id, ...parsed.value, updated_at: new Date().toISOString() }, { onConflict: 'account_id' });
    setBusy(false);
    if (error) toast.error(`Could not save: ${error.message}`);
    else toast.success('Billing details saved. They apply to future invoices.');
  }

  if (!loaded) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const gstinState = values.gstin.trim().length >= 2 ? values.gstin.trim().slice(0, 2) : '';

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="bd-name">Company / legal name</Label>
          <Input id="bd-name" value={values.legal_name} onChange={(e) => set('legal_name', e.target.value)} disabled={!canEdit} className="bg-muted" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="bd-gstin">GSTIN (optional)</Label>
          <Input
            id="bd-gstin"
            value={values.gstin}
            onChange={(e) => set('gstin', e.target.value.toUpperCase())}
            placeholder="For input tax credit"
            disabled={!canEdit}
            className="bg-muted"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="bd-state">State</Label>
          <select
            id="bd-state"
            className={SELECT}
            value={gstinState || values.state_code}
            onChange={(e) => set('state_code', e.target.value)}
            disabled={!canEdit || Boolean(gstinState)}
          >
            <option value="">Choose state</option>
            {Object.entries(GST_STATES).map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="bd-address">Billing address</Label>
          <textarea
            id="bd-address"
            rows={2}
            value={values.address}
            onChange={(e) => set('address', e.target.value)}
            disabled={!canEdit}
            className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="bd-email">Invoice email</Label>
          <Input id="bd-email" type="email" value={values.email} onChange={(e) => set('email', e.target.value)} disabled={!canEdit} className="bg-muted" />
        </div>
      </div>
      {canEdit ? (
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Save billing details'}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Only the account owner or an admin can change billing details.</p>
      )}
    </form>
  );
}

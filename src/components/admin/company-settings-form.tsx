'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { stateName } from '@/lib/platform/gst';
import type { CompanySettings } from '@/lib/platform/admin-data';

const FIELDS: { key: keyof CompanySettings; label: string; placeholder?: string; wide?: boolean }[] = [
  { key: 'legal_name', label: 'Legal name', placeholder: 'As on the GST certificate', wide: true },
  { key: 'trade_name', label: 'Trade name (optional)' },
  { key: 'gstin', label: 'GSTIN', placeholder: '15 characters' },
  { key: 'pan', label: 'PAN (optional, taken from GSTIN)' },
  { key: 'email', label: 'Billing email' },
  { key: 'phone', label: 'Billing phone' },
  { key: 'invoice_prefix', label: 'Invoice number prefix', placeholder: 'TEL' },
  { key: 'sac_code', label: 'SAC code', placeholder: '998314' },
];

export function CompanySettingsForm({ settings }: { settings: CompanySettings }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      [...FIELDS.map((f) => f.key), 'address', 'invoice_notes'].map((k) => [
        k,
        (settings[k as keyof CompanySettings] as string | null) ?? '',
      ]),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const set = (k: string, v: string) => setValues((prev) => ({ ...prev, [k]: v }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch('/api/admin/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: 'error', text: data.error ?? `Request failed (${res.status})` });
        return;
      }
      setMessage({
        kind: 'ok',
        text: data.issued > 0 ? `Saved. Issued ${data.issued} invoice(s) for earlier payments.` : 'Saved.',
      });
      router.refresh();
    } catch {
      setMessage({ kind: 'error', text: 'Network error. Try again.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-5 rounded-xl border border-border bg-card p-5">
      <div className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map((f) => (
          <div key={f.key} className={`space-y-1.5 ${f.wide ? 'sm:col-span-2' : ''}`}>
            <Label htmlFor={`co-${f.key}`}>{f.label}</Label>
            <Input
              id={`co-${f.key}`}
              value={values[f.key]}
              placeholder={f.placeholder}
              onChange={(e) => set(f.key, e.target.value)}
              className="bg-muted"
            />
          </div>
        ))}
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="co-address">Registered address</Label>
          <textarea
            id="co-address"
            rows={3}
            value={values.address}
            onChange={(e) => set('address', e.target.value)}
            className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground"
          />
          <p className="text-xs text-muted-foreground">
            State for tax: {stateName(values.gstin?.trim().slice(0, 2) || null)} (from the GSTIN)
          </p>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="co-notes">Invoice footer note (optional)</Label>
          <textarea
            id="co-notes"
            rows={2}
            value={values.invoice_notes}
            onChange={(e) => set('invoice_notes', e.target.value)}
            placeholder="e.g. Bank details, terms, 'This is a computer-generated invoice.'"
            className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground"
          />
        </div>
      </div>
      <div className="flex items-center justify-end gap-3">
        {message && (
          <span className={message.kind === 'ok' ? 'text-sm text-emerald-400' : 'text-sm text-red-400'}>{message.text}</span>
        )}
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </form>
  );
}

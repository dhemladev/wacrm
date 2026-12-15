'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatInrPaise } from '@/lib/platform/money';
import { SELECT_CLASS } from './subscription-fields';

const KIND_LABELS: Record<string, string> = {
  topup: 'Top-up',
  adjustment: 'Adjustment',
  message_charge: 'Message',
  refund: 'Refund',
};

export function WalletPanel({
  accountId,
  billingMode,
  balancePaise,
  monthSpendPaise,
  transactions,
}: {
  accountId: string;
  billingMode: string;
  balancePaise: number;
  monthSpendPaise: number;
  transactions: {
    id: string;
    kind: string;
    amount_paise: number;
    balance_after: number;
    description: string | null;
    created_at: string;
  }[];
}) {
  const router = useRouter();
  const [kind, setKind] = useState<'topup' | 'adjustment'>('topup');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!window.confirm(`${kind === 'topup' ? 'Add' : 'Apply'} ₹${amount} to this wallet?`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/clients/${accountId}/wallet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, amount, note }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: 'error', text: data.error ?? `Request failed (${res.status})` });
        return;
      }
      setAmount('');
      setNote('');
      setMessage({ kind: 'ok', text: 'Wallet updated.' });
      router.refresh();
    } catch {
      setMessage({ kind: 'error', text: 'Network error. Try again.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">Wallet</h2>
        {billingMode !== 'wallet' && (
          <span className="text-xs text-muted-foreground">
            This client pays Meta directly; the wallet is only used in wallet billing mode.
          </span>
        )}
      </div>
      <div className="flex flex-wrap gap-8">
        <div>
          <p className="text-xs text-muted-foreground">Balance</p>
          <p className={`text-xl font-semibold ${balancePaise < 0 ? 'text-red-400' : 'text-foreground'}`}>
            {formatInrPaise(balancePaise)}
          </p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">Message spend this month</p>
          <p className="text-xl font-semibold text-foreground">{formatInrPaise(monthSpendPaise)}</p>
        </div>
      </div>

      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-[10rem_8rem_1fr_auto] sm:items-end">
        <div className="space-y-1.5">
          <Label htmlFor="wallet-kind">Type</Label>
          <select
            id="wallet-kind"
            className={SELECT_CLASS}
            value={kind}
            onChange={(e) => setKind(e.target.value as 'topup' | 'adjustment')}
          >
            <option value="topup">Top-up (payment received)</option>
            <option value="adjustment">Adjustment (+ or −)</option>
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="wallet-amount">Amount (₹)</Label>
          <Input
            id="wallet-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder={kind === 'topup' ? '5000' : '-150'}
            className="bg-muted"
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="wallet-note">Note</Label>
          <Input
            id="wallet-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. NEFT UTR 1234, invoice TEL/2026-27/0007"
            className="bg-muted"
            required
          />
        </div>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Apply'}
        </Button>
      </form>
      {message && (
        <p className={message.kind === 'ok' ? 'text-sm text-emerald-400' : 'text-sm text-red-400'}>{message.text}</p>
      )}

      {transactions.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="pb-2 font-normal">Date</th>
                <th className="pb-2 font-normal">Type</th>
                <th className="pb-2 font-normal">Details</th>
                <th className="pb-2 text-right font-normal">Amount</th>
                <th className="pb-2 text-right font-normal">Balance</th>
              </tr>
            </thead>
            <tbody>
              {transactions.map((t) => (
                <tr key={t.id} className="border-t border-border">
                  <td className="py-1.5 text-muted-foreground">
                    {new Date(t.created_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}
                  </td>
                  <td className="py-1.5">{KIND_LABELS[t.kind] ?? t.kind}</td>
                  <td className="py-1.5 text-muted-foreground">{t.description ?? ''}</td>
                  <td className={`py-1.5 text-right ${t.amount_paise > 0 ? 'text-emerald-400' : ''}`}>
                    {t.amount_paise > 0 ? '+' : ''}
                    {formatInrPaise(t.amount_paise)}
                  </td>
                  <td className="py-1.5 text-right text-muted-foreground">{formatInrPaise(t.balance_after)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

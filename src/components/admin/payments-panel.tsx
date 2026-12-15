'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { formatInrPaise, rupeesToPaise } from '@/lib/platform/money';
import { SELECT_CLASS } from './subscription-fields';

interface Payment {
  id: string;
  purpose: string;
  provider: string;
  base_paise: number;
  gst_paise: number;
  total_paise: number;
  billing_cycle: string | null;
  reference: string | null;
  razorpay_payment_id: string | null;
  period_end: string | null;
  paid_at: string | null;
  created_at: string;
}

export function PaymentsPanel({
  accountId,
  plans,
  currentPlan,
  currentCycle,
  payments,
}: {
  accountId: string;
  plans: { code: string; name: string; price_monthly_paise: number; price_yearly_paise: number }[];
  currentPlan: string | null;
  currentCycle: string;
  payments: Payment[];
}) {
  const router = useRouter();
  const [plan, setPlan] = useState(currentPlan ?? plans[0]?.code ?? '');
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>(currentCycle === 'yearly' ? 'yearly' : 'monthly');
  const listPrice = (() => {
    const p = plans.find((x) => x.code === plan);
    return p ? (cycle === 'yearly' ? p.price_yearly_paise : p.price_monthly_paise) / 100 : 0;
  })();
  const [amount, setAmount] = useState('');
  const [withGst, setWithGst] = useState(true);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const base = rupeesToPaise(amount || String(listPrice)) ?? 0;
  const gst = withGst ? Math.round(base * 0.18) : 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!window.confirm(`Record ${formatInrPaise(base + gst)} received and extend the plan by one ${cycle === 'yearly' ? 'year' : 'month'}?`)) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/clients/${accountId}/renewal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan_code: plan, cycle, amount: amount || String(listPrice), gst: withGst, reference }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: 'error', text: data.error ?? `Request failed (${res.status})` });
        return;
      }
      setMessage({
        kind: 'ok',
        text: `Renewed${data.period_end ? ` until ${new Date(data.period_end).toLocaleDateString('en-IN', { dateStyle: 'medium' })}` : ''}.`,
      });
      setReference('');
      setAmount('');
      router.refresh();
    } catch {
      setMessage({ kind: 'error', text: 'Network error. Try again.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-border bg-card p-5">
      <h2 className="text-sm font-semibold text-foreground">Payments</h2>

      <form onSubmit={submit} className="space-y-3 rounded-lg border border-border p-4">
        <p className="text-sm font-medium text-foreground">Record offline renewal</p>
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="space-y-1.5">
            <Label htmlFor="ren-plan">Plan</Label>
            <select id="ren-plan" className={SELECT_CLASS} value={plan} onChange={(e) => setPlan(e.target.value)}>
              {plans.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ren-cycle">Cycle</Label>
            <select
              id="ren-cycle"
              className={SELECT_CLASS}
              value={cycle}
              onChange={(e) => setCycle(e.target.value as 'monthly' | 'yearly')}
            >
              <option value="monthly">1 month</option>
              <option value="yearly">1 year</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ren-amount">Received excl. GST (₹)</Label>
            <Input
              id="ren-amount"
              inputMode="decimal"
              value={amount}
              placeholder={String(listPrice)}
              onChange={(e) => setAmount(e.target.value)}
              className="bg-muted"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ren-ref">Reference</Label>
            <Input
              id="ren-ref"
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              placeholder="UTR / cheque no."
              className="bg-muted"
              required
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-foreground">
            <input type="checkbox" checked={withGst} onChange={(e) => setWithGst(e.target.checked)} />
            Add 18% GST ({formatInrPaise(gst)}) · total {formatInrPaise(base + gst)}
          </label>
          <div className="flex items-center gap-3">
            {message && (
              <span className={message.kind === 'ok' ? 'text-sm text-emerald-400' : 'text-sm text-red-400'}>{message.text}</span>
            )}
            <Button type="submit" disabled={busy || !plan}>
              {busy ? 'Saving…' : 'Record and extend'}
            </Button>
          </div>
        </div>
      </form>

      {payments.length === 0 ? (
        <p className="text-sm text-muted-foreground">No payments yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="pb-2 font-normal">Paid</th>
                <th className="pb-2 font-normal">For</th>
                <th className="pb-2 font-normal">Method / reference</th>
                <th className="pb-2 text-right font-normal">Base</th>
                <th className="pb-2 text-right font-normal">GST</th>
                <th className="pb-2 text-right font-normal">Total</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id} className="border-t border-border">
                  <td className="py-1.5 text-muted-foreground">
                    {new Date(p.paid_at ?? p.created_at).toLocaleDateString('en-IN', { dateStyle: 'medium' })}
                  </td>
                  <td className="py-1.5">
                    {p.purpose === 'wallet_topup'
                      ? 'Wallet recharge'
                      : `Renewal, ${p.billing_cycle === 'yearly' ? '1 year' : '1 month'}`}
                  </td>
                  <td className="py-1.5 text-muted-foreground">
                    {p.provider === 'razorpay' ? `Razorpay ${p.razorpay_payment_id ?? ''}` : `Offline · ${p.reference ?? ''}`}
                  </td>
                  <td className="py-1.5 text-right">{formatInrPaise(p.base_paise)}</td>
                  <td className="py-1.5 text-right text-muted-foreground">{formatInrPaise(p.gst_paise)}</td>
                  <td className="py-1.5 text-right font-medium">{formatInrPaise(p.total_paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { payWithRazorpay } from '@/lib/billing/checkout';
import { formatInrPaise, rupeesToPaise } from '@/lib/platform/money';

const GST_RATE = 0.18;
const QUICK_AMOUNTS = [500, 1000, 2500, 5000];

function canPay(role: string | null | undefined) {
  return role === 'owner' || role === 'admin';
}

/** Wallet recharge card (wallet-billed accounts). */
export function RechargeCard({ onPaid }: { onPaid: () => void }) {
  const { accountRole, user, profile } = useAuth();
  const [amount, setAmount] = useState('1000');
  const [busy, setBusy] = useState(false);
  const paise = rupeesToPaise(amount) ?? 0;
  const gst = Math.round(paise * GST_RATE);

  if (!canPay(accountRole)) {
    return <p className="text-sm text-muted-foreground">Ask your account owner or an admin to recharge the wallet.</p>;
  }

  async function pay() {
    setBusy(true);
    const r = await payWithRazorpay(
      { purpose: 'wallet_topup', amount },
      { email: user?.email, name: profile?.full_name },
    );
    setBusy(false);
    if (r.status === 'paid') {
      toast.success(`₹${amount} added to your wallet.`);
      onPaid();
    } else if (r.status === 'failed') {
      toast.error(r.message);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {QUICK_AMOUNTS.map((a) => (
          <button
            key={a}
            type="button"
            onClick={() => setAmount(String(a))}
            className={`rounded-full border px-3 py-1 text-sm ${
              amount === String(a) ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:bg-muted'
            }`}
          >
            ₹{a.toLocaleString('en-IN')}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Input
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          aria-label="Recharge amount in rupees"
          className="bg-muted sm:w-40"
        />
        <Button onClick={pay} disabled={busy || paise < 10000}>
          {busy ? 'Opening…' : `Pay ${formatInrPaise(paise + gst)}`}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {formatInrPaise(paise)} credit + {formatInrPaise(gst)} GST (18%). Minimum ₹100. UPI, cards and netbanking via
        Razorpay.
      </p>
    </div>
  );
}

interface PlanOption {
  code: string;
  name: string;
  description: string | null;
  price_monthly_paise: number;
  price_yearly_paise: number;
  is_current: boolean;
}

/** Renew or change plan. */
export function RenewCard({ currentCycle, onPaid }: { currentCycle: string; onPaid: () => void }) {
  const { accountRole, user, profile } = useAuth();
  const [plans, setPlans] = useState<PlanOption[]>([]);
  const [cycle, setCycle] = useState<'monthly' | 'yearly'>(currentCycle === 'yearly' ? 'yearly' : 'monthly');
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    createClient()
      .rpc('my_plan_options')
      .then(({ data }) => {
        const list = (data ?? []) as PlanOption[];
        setPlans(list);
        setSelected(list.find((p) => p.is_current)?.code ?? list[0]?.code ?? null);
      });
  }, []);

  if (!canPay(accountRole)) {
    return <p className="text-sm text-muted-foreground">Ask your account owner or an admin to renew the plan.</p>;
  }
  if (plans.length === 0) return <p className="text-sm text-muted-foreground">No plans available.</p>;

  const plan = plans.find((p) => p.code === selected);
  const base = plan ? Number(cycle === 'yearly' ? plan.price_yearly_paise : plan.price_monthly_paise) : 0;
  const gst = Math.round(base * GST_RATE);

  async function pay() {
    if (!plan) return;
    setBusy(true);
    const r = await payWithRazorpay(
      { purpose: 'plan_renewal', plan_code: plan.code, cycle },
      { email: user?.email, name: profile?.full_name },
    );
    setBusy(false);
    if (r.status === 'paid') {
      toast.success(`${plan.name} plan renewed.`);
      onPaid();
    } else if (r.status === 'failed') {
      toast.error(r.message);
    }
  }

  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg border border-border p-0.5 text-sm" role="radiogroup" aria-label="Billing cycle">
        {(['monthly', 'yearly'] as const).map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={cycle === c}
            onClick={() => setCycle(c)}
            className={`rounded-md px-3 py-1 ${cycle === c ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}
          >
            {c === 'monthly' ? 'Monthly' : 'Yearly'}
          </button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {plans.map((p) => {
          const price = Number(cycle === 'yearly' ? p.price_yearly_paise : p.price_monthly_paise);
          return (
            <button
              key={p.code}
              type="button"
              onClick={() => setSelected(p.code)}
              className={`rounded-xl border p-4 text-left transition-colors ${
                selected === p.code ? 'border-primary/60 bg-primary/5 ring-2 ring-primary/30' : 'border-border hover:bg-muted/40'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">{p.name}</span>
                {p.is_current && <span className="text-xs text-primary">Current</span>}
              </div>
              <p className="mt-1 text-lg font-semibold text-foreground">
                {formatInrPaise(price)}
                <span className="text-xs font-normal text-muted-foreground"> / {cycle === 'yearly' ? 'year' : 'month'}</span>
              </p>
              {p.description && <p className="mt-1 text-xs text-muted-foreground">{p.description}</p>}
            </button>
          );
        })}
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-muted-foreground">
          {formatInrPaise(base)} + {formatInrPaise(gst)} GST (18%). Renewing early adds a full{' '}
          {cycle === 'yearly' ? 'year' : 'month'} after your current end date.
        </p>
        <Button onClick={pay} disabled={busy || !plan || base <= 0}>
          {busy ? 'Opening…' : `Pay ${formatInrPaise(base + gst)}`}
        </Button>
      </div>
    </div>
  );
}

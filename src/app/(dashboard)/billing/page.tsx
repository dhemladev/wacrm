'use client';

import { useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useAccountAccess } from '@/components/layout/platform-access-gate';
import { STATUS_LABELS } from '@/lib/platform/access';
import { formatInrPaise } from '@/lib/platform/money';
import { RechargeCard, RenewCard } from '@/components/billing/payment-actions';
import { BillingDetailsForm } from '@/components/billing/billing-details-form';

interface WalletState {
  billing_mode: 'wallet' | 'byo_meta';
  balance_paise: number;
  credit_limit_paise: number;
  can_send_templates: boolean;
}
interface UsageRow {
  category: string;
  messages: number;
  billable: number;
  amount_paise: number;
}
interface Txn {
  id: string;
  kind: string;
  amount_paise: number;
  balance_after: number;
  description: string | null;
  created_at: string;
}

interface InvoiceRow {
  id: string;
  number: string;
  issued_at: string;
  total_paise: number;
}

interface Payment {
  id: string;
  purpose: string;
  provider: string;
  billing_cycle: string | null;
  total_paise: number;
  paid_at: string | null;
  created_at: string;
}

const CATEGORY_LABELS: Record<string, string> = {
  marketing: 'Marketing',
  utility: 'Utility',
  authentication: 'Authentication',
  service: 'Service (replies)',
  free: 'Free',
};
const KIND_LABELS: Record<string, string> = {
  topup: 'Top-up',
  adjustment: 'Adjustment',
  message_charge: 'Message',
  refund: 'Refund',
};

function startOfMonthIst(): Date {
  const now = new Date(Date.now() + 5.5 * 3600_000);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 5.5 * 3600_000);
}

export default function BillingPage() {
  const access = useAccountAccess();
  const [wallet, setWallet] = useState<WalletState | null>(null);
  const [usage, setUsage] = useState<UsageRow[]>([]);
  const [txns, setTxns] = useState<Txn[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const supabase = createClient();
    Promise.all([
      supabase.rpc('my_wallet_state'),
      supabase.rpc('my_usage_summary', { p_from: startOfMonthIst().toISOString() }),
      supabase
        .from('wallet_transactions')
        .select('id, kind, amount_paise, balance_after, description, created_at')
        .order('created_at', { ascending: false })
        .limit(50),
      supabase
        .from('payment_orders')
        .select('id, purpose, provider, billing_cycle, total_paise, paid_at, created_at')
        .eq('status', 'paid')
        .order('created_at', { ascending: false })
        .limit(24),
      supabase
        .from('invoices')
        .select('id, number, issued_at, total_paise')
        .order('issued_at', { ascending: false })
        .limit(24),
    ]).then(([w, u, t, p, inv]) => {
      if (w.error || u.error || t.error) {
        setError('Could not load billing details. Please refresh.');
      } else {
        setWallet(w.data as WalletState);
        setUsage((u.data ?? []) as UsageRow[]);
        setTxns((t.data ?? []) as Txn[]);
        setPayments((p.data ?? []) as Payment[]);
        setInvoices((inv.data ?? []) as InvoiceRow[]);
      }
      setLoading(false);
    });
  }, []);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }
  if (error || !wallet) return <p className="text-sm text-red-400">{error ?? 'Could not load billing details.'}</p>;

  const isWallet = wallet.billing_mode === 'wallet';
  const totalMessages = usage.reduce((s, r) => s + Number(r.messages), 0);
  const totalSpend = usage.reduce((s, r) => s + Number(r.amount_paise), 0);
  const monthName = new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Billing</h1>
        <p className="mt-1 text-sm text-muted-foreground">Your Telesure plan, wallet and WhatsApp usage.</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-border bg-card p-5">
          <p className="text-xs uppercase tracking-wide text-muted-foreground">Plan</p>
          <p className="mt-1 text-lg font-semibold text-foreground">{access?.plan_name ?? '—'}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {access ? STATUS_LABELS[access.status] : ''}
            {access?.period_end
              ? ` · until ${new Date(access.period_end).toLocaleDateString('en-IN', { dateStyle: 'medium' })}`
              : ''}
          </p>
          <p className="mt-3 text-xs text-muted-foreground">
            {isWallet
              ? 'WhatsApp messages are charged to your Telesure wallet.'
              : 'WhatsApp message charges are billed to you directly by Meta.'}
          </p>
        </div>

        {isWallet && (
          <div className="rounded-xl border border-border bg-card p-5">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Wallet balance</p>
            <p
              className={`mt-1 text-2xl font-semibold ${
                wallet.can_send_templates ? (wallet.balance_paise < 10000 ? 'text-amber-400' : 'text-foreground') : 'text-red-400'
              }`}
            >
              {formatInrPaise(wallet.balance_paise)}
            </p>
            {wallet.credit_limit_paise > 0 && (
              <p className="mt-1 text-sm text-muted-foreground">Credit limit {formatInrPaise(wallet.credit_limit_paise)}</p>
            )}
            {!wallet.can_send_templates && (
              <p className="mt-2 text-xs text-red-300">
                Template messages and broadcasts are paused. Replies to customers still work.
              </p>
            )}
          </div>
        )}
      </div>

      {isWallet && (
        <div className="rounded-xl border border-border bg-card p-5">
          <h2 className="mb-3 text-sm font-semibold text-foreground">Recharge wallet</h2>
          <RechargeCard onPaid={() => window.location.reload()} />
        </div>
      )}

      <div className="rounded-xl border border-border bg-card p-5">
        <h2 className="mb-1 text-sm font-semibold text-foreground">Renew or change plan</h2>
        <p className="mb-4 text-xs text-muted-foreground">
          {access?.status === 'past_due' || access?.status === 'expired'
            ? 'Your plan has ended. Renew to keep using the panel.'
            : access?.status === 'trialing'
              ? 'You are on a free trial. Pick a plan now and your paid period starts when the trial ends, so you keep the remaining trial days.'
              : 'Pay for your next period in advance, or switch plans.'}
        </p>
        <RenewCard currentCycle={access?.billing_cycle ?? 'monthly'} onPaid={() => window.location.reload()} />
      </div>

      <div className="rounded-xl border border-border bg-card p-5">
        <h2 className="mb-1 text-sm font-semibold text-foreground">Billing details</h2>
        <p className="mb-4 text-xs text-muted-foreground">Printed on your GST invoices. Add your GSTIN to claim input tax credit.</p>
        <BillingDetailsForm />
      </div>

      {invoices.length > 0 && (
        <div className="rounded-xl border border-border bg-card p-5">
          <h2 className="mb-3 text-sm font-semibold text-foreground">Invoices</h2>
          <ul className="divide-y divide-border text-sm">
            {invoices.map((inv) => (
              <li key={inv.id} className="flex items-center justify-between py-2">
                <a href={`/invoice/${inv.id}`} target="_blank" rel="noreferrer" className="font-mono text-primary hover:underline">
                  {inv.number}
                </a>
                <span className="text-muted-foreground">
                  {new Date(inv.issued_at).toLocaleDateString('en-IN', { dateStyle: 'medium' })} ·{' '}
                  {formatInrPaise(Number(inv.total_paise))}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {payments.length > 0 && (
        <div className="rounded-xl border border-border bg-card p-5">
          <h2 className="mb-3 text-sm font-semibold text-foreground">Payments</h2>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="pb-2 font-normal">Date</th>
                <th className="pb-2 font-normal">For</th>
                <th className="pb-2 font-normal">Method</th>
                <th className="pb-2 text-right font-normal">Amount (incl. GST)</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id} className="border-t border-border">
                  <td className="py-2 text-muted-foreground">
                    {new Date(p.paid_at ?? p.created_at).toLocaleDateString('en-IN', { dateStyle: 'medium' })}
                  </td>
                  <td className="py-2">
                    {p.purpose === 'wallet_topup'
                      ? 'Wallet recharge'
                      : `Plan renewal (${p.billing_cycle === 'yearly' ? '1 year' : '1 month'})`}
                  </td>
                  <td className="py-2 text-muted-foreground">{p.provider === 'razorpay' ? 'Online' : 'Offline'}</td>
                  <td className="py-2 text-right">{formatInrPaise(Number(p.total_paise))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="rounded-xl border border-border bg-card p-5">
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-sm font-semibold text-foreground">Usage in {monthName}</h2>
          <span className="text-xs text-muted-foreground">Delivered messages</span>
        </div>
        {usage.length === 0 ? (
          <p className="text-sm text-muted-foreground">No delivered messages yet this month.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="pb-2 font-normal">Category</th>
                <th className="pb-2 text-right font-normal">Messages</th>
                <th className="pb-2 text-right font-normal">Charged by Meta</th>
                {isWallet && <th className="pb-2 text-right font-normal">Cost</th>}
              </tr>
            </thead>
            <tbody>
              {usage.map((r) => (
                <tr key={r.category} className="border-t border-border">
                  <td className="py-2 text-foreground">{CATEGORY_LABELS[r.category] ?? r.category}</td>
                  <td className="py-2 text-right">{Number(r.messages).toLocaleString('en-IN')}</td>
                  <td className="py-2 text-right text-muted-foreground">{Number(r.billable).toLocaleString('en-IN')}</td>
                  {isWallet && <td className="py-2 text-right">{formatInrPaise(Number(r.amount_paise))}</td>}
                </tr>
              ))}
              <tr className="border-t border-border font-medium">
                <td className="py-2 text-foreground">Total</td>
                <td className="py-2 text-right">{totalMessages.toLocaleString('en-IN')}</td>
                <td />
                {isWallet && <td className="py-2 text-right">{formatInrPaise(totalSpend)}</td>}
              </tr>
            </tbody>
          </table>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          Meta gives every number 1,000 free service replies a month, and replies after a Click-to-WhatsApp ad are free.
          {isWallet ? ' Prices exclude GST.' : ''}
        </p>
      </div>

      {isWallet && (
        <div className="rounded-xl border border-border bg-card p-5">
          <h2 className="mb-3 text-sm font-semibold text-foreground">Wallet history</h2>
          {txns.length === 0 ? (
            <p className="text-sm text-muted-foreground">No transactions yet.</p>
          ) : (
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
                {txns.map((t) => (
                  <tr key={t.id} className="border-t border-border">
                    <td className="py-2 text-muted-foreground">
                      {new Date(t.created_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                    </td>
                    <td className="py-2">{KIND_LABELS[t.kind] ?? t.kind}</td>
                    <td className="py-2 text-muted-foreground">{t.description ?? ''}</td>
                    <td className={`py-2 text-right ${t.amount_paise < 0 ? 'text-foreground' : 'text-emerald-400'}`}>
                      {t.amount_paise > 0 ? '+' : ''}
                      {formatInrPaise(Number(t.amount_paise))}
                    </td>
                    <td className="py-2 text-right text-muted-foreground">{formatInrPaise(Number(t.balance_after))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

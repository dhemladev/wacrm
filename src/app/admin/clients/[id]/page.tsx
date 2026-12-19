import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ClientEditor } from '@/components/admin/client-editor';
import { StatusBadge } from '@/components/admin/status-badge';
import { TrialActions } from '@/components/admin/trial-actions';
import {
  getClient,
  getClientWallet,
  listClientMembers,
  listClientInvoices,
  listClientPayments,
  listPlans,
} from '@/lib/platform/admin-data';
import { formatInrPaise } from '@/lib/platform/money';
import { PaymentsPanel } from '@/components/admin/payments-panel';
import { WalletPanel } from '@/components/admin/wallet-panel';
import { WabaMoveCard } from '@/components/settings/waba-move-card';

type Params = { params: Promise<{ id: string }> };

export default async function AdminClientPage({ params }: Params) {
  const { id } = await params;
  const [client, plans] = await Promise.all([getClient(id), listPlans()]);
  if (!client) notFound();
  const [members, wallet, payments, invoices] = await Promise.all([
    listClientMembers(id),
    getClientWallet(id),
    listClientPayments(id),
    listClientInvoices(id),
  ]);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div className="space-y-1">
        <Link href="/admin/clients" className="text-sm text-muted-foreground hover:underline">
          ← Clients
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold text-foreground">{client.name}</h1>
          <StatusBadge status={client.effective_status} />
        </div>
        <p className="text-sm text-muted-foreground">
          Created {new Date(client.created_at).toLocaleDateString('en-IN', { dateStyle: 'medium' })} ·{' '}
          WhatsApp {client.whatsapp_number_id ? 'connected' : 'not connected'}
        </p>
        {client.whatsapp_numbers.length > 0 && (
          <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
            {client.whatsapp_numbers.map((n) => (
              <li key={n.phone}>
                {n.label ? `${n.label} · ` : ''}
                {n.phone}
                {n.is_default ? ' (main)' : ''} · {n.status ?? 'unknown'}
              </li>
            ))}
          </ul>
        )}
      </div>

      {client.subscription?.status === 'trialing' && (
        <TrialActions accountId={client.account_id} periodEnd={client.subscription.period_end} />
      )}

      {client.whatsapp_numbers.length > 0 && (
        <WabaMoveCard endpoint={`/api/admin/clients/${client.account_id}/whatsapp-move`} />
      )}

      <ClientEditor
        accountId={client.account_id}
        name={client.name}
        subscription={client.subscription}
        plans={plans.map((p) => ({ code: p.code, name: p.name, is_active: p.is_active }))}
      />

      <PaymentsPanel
        accountId={client.account_id}
        plans={plans
          .filter((p) => p.is_active || p.code === client.subscription?.plan_code)
          .map((p) => ({
            code: p.code,
            name: p.name,
            price_monthly_paise: p.price_monthly_paise,
            price_yearly_paise: p.price_yearly_paise,
          }))}
        currentPlan={client.subscription?.plan_code ?? null}
        currentCycle={client.subscription?.billing_cycle ?? 'monthly'}
        payments={payments}
      />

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
                  {formatInrPaise(inv.total_paise)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <WalletPanel
        accountId={client.account_id}
        billingMode={client.subscription?.billing_mode ?? 'byo_meta'}
        balancePaise={wallet.balance_paise}
        monthSpendPaise={wallet.month_spend_paise}
        transactions={wallet.transactions}
      />

      <div className="rounded-xl border border-border bg-card p-5">
        <h2 className="mb-3 text-sm font-semibold text-foreground">Users ({members.length})</h2>
        <ul className="divide-y divide-border text-sm">
          {members.map((m, i) => (
            <li key={`${m.email}-${i}`} className="flex items-center justify-between py-2">
              <span>
                <span className="text-foreground">{m.full_name || m.email}</span>
                {m.full_name && <span className="ml-2 text-muted-foreground">{m.email}</span>}
              </span>
              <span className="text-xs capitalize text-muted-foreground">{m.role}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

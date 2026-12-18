import Link from 'next/link';
import { buttonVariants } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { StatusBadge } from '@/components/admin/status-badge';
import { listClients, listPlans } from '@/lib/platform/admin-data';

function formatDate(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '—';
}

export default async function AdminClientsPage() {
  const [clients, plans] = await Promise.all([listClients(), listPlans()]);
  const planName = new Map(plans.map((p) => [p.code, p.name]));
  const pending = clients.filter((c) => c.effective_status === 'pending').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Clients</h1>
          <p className="text-sm text-muted-foreground">
            {clients.length} {clients.length === 1 ? 'account' : 'accounts'}
            {pending > 0 ? ` · ${pending} waiting for activation` : ''}
          </p>
        </div>
        <Link href="/admin/clients/new" className={buttonVariants({ size: 'sm' })}>
          New client
        </Link>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Client</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Plan</TableHead>
              <TableHead>Billing</TableHead>
              <TableHead>Renews / ends</TableHead>
              <TableHead>WhatsApp</TableHead>
              <TableHead className="text-right">Users</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {clients.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                  No clients yet.
                </TableCell>
              </TableRow>
            )}
            {clients.map((c) => (
              <TableRow key={c.account_id}>
                <TableCell>
                  <Link href={`/admin/clients/${c.account_id}`} className="font-medium text-foreground hover:underline">
                    {c.name}
                  </Link>
                  <div className="text-xs text-muted-foreground">{c.owner_email ?? '—'}</div>
                </TableCell>
                <TableCell>
                  <StatusBadge status={c.effective_status} />
                </TableCell>
                <TableCell className="text-sm">
                  {c.subscription?.plan_code ? planName.get(c.subscription.plan_code) ?? c.subscription.plan_code : '—'}
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {c.subscription?.billing_mode === 'wallet' ? 'Wallet' : 'Own Meta billing'}
                  {c.subscription ? ` · ${c.subscription.billing_cycle}` : ''}
                </TableCell>
                <TableCell className="text-sm text-muted-foreground">{formatDate(c.subscription?.period_end)}</TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {c.whatsapp_number_id
                    ? c.whatsapp_numbers.length > 1
                      ? `Connected · ${c.whatsapp_numbers.length} numbers`
                      : 'Connected'
                    : 'Not connected'}
                </TableCell>
                <TableCell className="text-right text-sm">{c.members}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

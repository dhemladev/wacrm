import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ClientEditor } from '@/components/admin/client-editor';
import { StatusBadge } from '@/components/admin/status-badge';
import { getClient, listClientMembers, listPlans } from '@/lib/platform/admin-data';

type Params = { params: Promise<{ id: string }> };

export default async function AdminClientPage({ params }: Params) {
  const { id } = await params;
  const [client, plans] = await Promise.all([getClient(id), listPlans()]);
  if (!client) notFound();
  const members = await listClientMembers(id);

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
      </div>

      <ClientEditor
        accountId={client.account_id}
        name={client.name}
        subscription={client.subscription}
        plans={plans.map((p) => ({ code: p.code, name: p.name, is_active: p.is_active }))}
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

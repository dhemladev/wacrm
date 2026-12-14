import { NewClientForm } from '@/components/admin/new-client-form';
import { listPlans } from '@/lib/platform/admin-data';

export default async function NewClientPage() {
  const plans = await listPlans();
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-xl font-semibold text-foreground">New client</h1>
        <p className="text-sm text-muted-foreground">
          Creates the client&apos;s account and owner login, and gives you a link to send them.
        </p>
      </div>
      <NewClientForm plans={plans.map((p) => ({ code: p.code, name: p.name, is_active: p.is_active }))} />
    </div>
  );
}

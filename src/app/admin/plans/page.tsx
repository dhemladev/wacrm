import { PlanEditor } from '@/components/admin/plan-editor';
import { listPlans } from '@/lib/platform/admin-data';
import { formatInrPaise } from '@/lib/platform/money';

const FEATURE_LABELS: Record<string, string> = {
  broadcasts: 'Broadcasts',
  scheduling: 'Scheduling',
  automations: 'Automations',
  flows: 'Flows',
  ai: 'AI agent',
  api: 'API',
};

export default async function AdminPlansPage() {
  const plans = await listPlans();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Plans</h1>
          <p className="text-sm text-muted-foreground">
            Prices exclude GST. Changing a plan affects every client on it.
          </p>
        </div>
        <PlanEditor isNew />
      </div>

      <div className="space-y-3">
        {plans.map((p) => (
          <div key={p.code} className="rounded-xl border border-border bg-card p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-foreground">{p.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{p.code}</span>
                  {!p.is_active && (
                    <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                      Hidden
                    </span>
                  )}
                </div>
                <p className="text-sm text-muted-foreground">
                  {formatInrPaise(p.price_monthly_paise)} / month · {formatInrPaise(p.price_yearly_paise)} / year ·{' '}
                  {p.limits?.max_agents ?? 'Unlimited'} users · {p.limits?.max_contacts?.toLocaleString('en-IN') ?? 'Unlimited'} contacts · {p.limits?.max_numbers ?? 'Unlimited'} numbers
                </p>
                <p className="text-xs text-muted-foreground">
                  {Object.entries(FEATURE_LABELS)
                    .filter(([k]) => p.features?.[k])
                    .map(([, label]) => label)
                    .join(' · ') || 'No gated features'}
                  {' · '}India marketing ₹{p.rate_card?.IN?.marketing ?? 0}, utility ₹{p.rate_card?.IN?.utility ?? 0}
                </p>
              </div>
              <PlanEditor plan={p} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

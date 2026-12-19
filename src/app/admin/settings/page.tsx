import { CompanySettingsForm } from '@/components/admin/company-settings-form';
import { TrialSettingsForm } from '@/components/admin/trial-settings-form';
import { getCompanySettings, listPlans } from '@/lib/platform/admin-data';
import { supabaseAdmin } from '@/lib/automations/admin-client';

export default async function AdminSettingsPage() {
  const [settings, plans, trial] = await Promise.all([
    getCompanySettings(),
    listPlans(),
    supabaseAdmin().from('platform_settings').select('trial_enabled, trial_plan_code, trial_days, trial_billing_mode, trial_template_cap').eq('id', 1).maybeSingle(),
  ]);
  const t = (trial.data ?? {}) as { trial_enabled?: boolean; trial_plan_code?: string | null; trial_days?: number; trial_billing_mode?: string; trial_template_cap?: number | null };
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-xl font-semibold text-foreground">Invoice settings</h1>
        <p className="text-sm text-muted-foreground">
          Telesure&apos;s details printed on every GST invoice. Invoices are issued automatically for each payment once
          these are saved; saving also invoices any earlier payments that don&apos;t have one yet.
        </p>
        {!settings.gstin && (
          <p className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
            No GSTIN yet: payments are recorded but no invoices are issued until you save these details.
          </p>
        )}
      </div>
      <CompanySettingsForm settings={settings} />

      <div className="pt-4">
        <h2 className="text-lg font-semibold text-foreground">Free trials</h2>
      </div>
      <TrialSettingsForm
        settings={{
          trial_enabled: t.trial_enabled === true,
          trial_plan_code: t.trial_plan_code ?? null,
          trial_days: t.trial_days ?? 14,
          trial_billing_mode: t.trial_billing_mode ?? 'byo_meta',
          trial_template_cap: t.trial_template_cap ?? null,
        }}
        plans={plans.map((p) => ({ code: p.code, name: p.name }))}
      />
    </div>
  );
}

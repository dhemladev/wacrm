import { CompanySettingsForm } from '@/components/admin/company-settings-form';
import { getCompanySettings } from '@/lib/platform/admin-data';

export default async function AdminSettingsPage() {
  const settings = await getCompanySettings();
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
    </div>
  );
}

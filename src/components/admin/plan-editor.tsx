'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const FEATURES: { key: string; label: string }[] = [
  { key: 'broadcasts', label: 'Broadcasts' },
  { key: 'scheduling', label: 'Scheduled broadcasts' },
  { key: 'retargeting', label: 'Retargeting & saved segments' },
  { key: 'click_tracking', label: 'Click tracking' },
  { key: 'carousel', label: 'Carousel templates' },
  { key: 'store_integrations', label: 'Store integrations (Shopify, WooCommerce)' },
  { key: 'whatsapp_forms', label: 'WhatsApp Forms' },
  { key: 'ad_conversions', label: 'Ad conversions (Meta Conversions API)' },
  { key: 'crm_integrations', label: 'CRM sync (HubSpot, Zoho, LeadSquared)' },
  { key: 'automations', label: 'Automations' },
  { key: 'flows', label: 'Chatbot flows' },
  { key: 'ai', label: 'AI agent & campaign writer' },
  { key: 'api', label: 'Public API & webhooks' },
  { key: 'teams', label: 'Teams & smart routing' },
  { key: 'reports', label: 'Reports & weekly summary' },
  { key: 'ai_actions', label: 'AI actions (orders, leads, webhooks)' },
  { key: 'embedded_signup', label: 'Connect WhatsApp with Facebook (self-serve)' },
  { key: 'sequences', label: 'Drip sequences' },
  { key: 'growth_tools', label: 'WhatsApp links & QR codes' },
  { key: 'website_widget', label: 'Website chat widget' },
  { key: 'coexistence', label: 'WhatsApp Business app + WACRM (Coexistence)' },
];
const CATEGORIES = ['marketing', 'utility', 'authentication', 'service'] as const;
const REGIONS: { key: 'IN' | 'default'; label: string }[] = [
  { key: 'IN', label: 'India (+91)' },
  { key: 'default', label: 'Other countries' },
];

export interface PlanEditorValue {
  code: string;
  name: string;
  description: string | null;
  price_monthly_paise: number;
  price_yearly_paise: number;
  features: Record<string, boolean>;
  limits: Record<string, number>;
  rate_card: Record<string, Record<string, number>>;
  is_active: boolean;
  sort_order: number;
}

export function PlanEditor({ plan, isNew = false }: { plan?: PlanEditorValue; isNew?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState(plan?.code ?? '');
  const [name, setName] = useState(plan?.name ?? '');
  const [description, setDescription] = useState(plan?.description ?? '');
  const [monthly, setMonthly] = useState(plan ? String(plan.price_monthly_paise / 100) : '');
  const [yearly, setYearly] = useState(plan ? String(plan.price_yearly_paise / 100) : '');
  const [features, setFeatures] = useState<Record<string, boolean>>(plan?.features ?? {});
  const [maxAgents, setMaxAgents] = useState(plan?.limits?.max_agents?.toString() ?? '');
  const [maxContacts, setMaxContacts] = useState(plan?.limits?.max_contacts?.toString() ?? '');
  const [maxNumbers, setMaxNumbers] = useState(plan?.limits?.max_numbers?.toString() ?? '');
  const [rates, setRates] = useState<Record<string, Record<string, string>>>(() => {
    const out: Record<string, Record<string, string>> = {};
    for (const r of REGIONS) {
      out[r.key] = {};
      for (const c of CATEGORIES) out[r.key][c] = String(plan?.rate_card?.[r.key]?.[c] ?? 0);
    }
    return out;
  });
  const [isActive, setIsActive] = useState(plan?.is_active ?? true);
  const [sortOrder, setSortOrder] = useState(String(plan?.sort_order ?? 0));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch('/api/admin/plans', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          name,
          description,
          price_monthly: monthly,
          price_yearly: yearly,
          features,
          limits: { max_agents: maxAgents, max_contacts: maxContacts, max_numbers: maxNumbers },
          rate_card: rates,
          is_active: isActive,
          sort_order: sortOrder,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ kind: 'error', text: data.error ?? `Request failed (${res.status})` });
        return;
      }
      setMessage({ kind: 'ok', text: 'Saved.' });
      router.refresh();
    } catch {
      setMessage({ kind: 'error', text: 'Network error. Try again.' });
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Button type="button" variant={isNew ? 'default' : 'outline'} size="sm" onClick={() => setOpen(true)}>
        {isNew ? 'New plan' : 'Edit'}
      </Button>
    );
  }

  return (
    // basis-full: in the page's flex-wrap rows the open form takes its own full-width line.
    <form onSubmit={save} className="mt-3 basis-full space-y-5 rounded-xl border border-border bg-muted/30 p-5 text-left">
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor={`code-${plan?.code ?? 'new'}`}>Code</Label>
          <Input
            id={`code-${plan?.code ?? 'new'}`}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            disabled={!isNew}
            placeholder="e.g. pro"
            className="bg-muted"
          />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor={`name-${plan?.code ?? 'new'}`}>Name</Label>
          <Input id={`name-${plan?.code ?? 'new'}`} value={name} onChange={(e) => setName(e.target.value)} className="bg-muted" />
        </div>
        <div className="space-y-1.5 sm:col-span-3">
          <Label htmlFor={`desc-${plan?.code ?? 'new'}`}>Description</Label>
          <Input
            id={`desc-${plan?.code ?? 'new'}`}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="bg-muted"
          />
        </div>
        <div className="space-y-1.5">
          <Label>Monthly price (₹, excl. GST)</Label>
          <Input inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} className="bg-muted" />
        </div>
        <div className="space-y-1.5">
          <Label>Yearly price (₹, excl. GST)</Label>
          <Input inputMode="decimal" value={yearly} onChange={(e) => setYearly(e.target.value)} className="bg-muted" />
        </div>
        <div className="space-y-1.5">
          <Label>Sort order</Label>
          <Input inputMode="numeric" value={sortOrder} onChange={(e) => setSortOrder(e.target.value)} className="bg-muted" />
        </div>
        <div className="space-y-1.5">
          <Label>Max users</Label>
          <Input
            inputMode="numeric"
            value={maxAgents}
            onChange={(e) => setMaxAgents(e.target.value)}
            placeholder="Unlimited"
            className="bg-muted"
          />
        </div>
        <div className="space-y-1.5">
          <Label>Max contacts</Label>
          <Input
            inputMode="numeric"
            value={maxContacts}
            onChange={(e) => setMaxContacts(e.target.value)}
            placeholder="Unlimited"
            className="bg-muted"
          />
        </div>
        <div className="space-y-1.5">
          <Label>Max WhatsApp numbers</Label>
          <Input
            inputMode="numeric"
            value={maxNumbers}
            onChange={(e) => setMaxNumbers(e.target.value)}
            placeholder="Unlimited"
            className="bg-muted"
          />
        </div>
        <label className="flex items-center gap-2 self-end pb-2 text-sm text-foreground">
          <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} />
          Available for new clients
        </label>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-foreground">Features</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {FEATURES.map((f) => (
            <label key={f.key} className="flex items-center gap-2 text-sm text-foreground">
              <input
                type="checkbox"
                checked={features[f.key] === true}
                onChange={(e) => setFeatures({ ...features, [f.key]: e.target.checked })}
              />
              {f.label}
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-foreground">
          Per-message rates for wallet clients (₹ per delivered message, excl. GST)
        </legend>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="py-1 pr-3 font-normal">Region</th>
                {CATEGORIES.map((c) => (
                  <th key={c} className="py-1 pr-3 font-normal capitalize">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {REGIONS.map((r) => (
                <tr key={r.key}>
                  <td className="py-1 pr-3 text-foreground">{r.label}</td>
                  {CATEGORIES.map((c) => (
                    <td key={c} className="py-1 pr-3">
                      <Input
                        inputMode="decimal"
                        aria-label={`${r.label} ${c} rate`}
                        value={rates[r.key][c]}
                        onChange={(e) =>
                          setRates({ ...rates, [r.key]: { ...rates[r.key], [c]: e.target.value } })
                        }
                        className="h-8 w-24 bg-muted"
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">
          Meta&apos;s own India rates (Jan 2026): marketing ₹0.8631, utility / authentication / service ₹0.115.
          Free messages (service inside Meta&apos;s free allowance, ad entry points) are never charged.
        </p>
      </fieldset>

      <div className="flex items-center justify-end gap-3">
        {message && (
          <span className={message.kind === 'ok' ? 'text-sm text-emerald-400' : 'text-sm text-red-400'}>{message.text}</span>
        )}
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Close
        </Button>
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Save plan'}
        </Button>
      </div>
    </form>
  );
}

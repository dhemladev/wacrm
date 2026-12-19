'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

interface Props {
  settings: { trial_enabled: boolean; trial_plan_code: string | null; trial_days: number; trial_billing_mode: string; trial_template_cap: number | null };
  plans: { code: string; name: string }[];
}

/** Telesure R7: free trials for self sign-ups. */
export function TrialSettingsForm({ settings, plans }: Props) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(settings.trial_enabled);
  const [plan, setPlan] = useState(settings.trial_plan_code ?? '');
  const [days, setDays] = useState(String(settings.trial_days));
  const [mode, setMode] = useState(settings.trial_billing_mode);
  const [cap, setCap] = useState(settings.trial_template_cap == null ? '' : String(settings.trial_template_cap));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/admin/trials', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trial_enabled: enabled, trial_plan_code: plan || null, trial_days: Number(days), trial_billing_mode: mode, trial_template_cap: cap === '' ? null : Number(cap) }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) setMsg({ ok: false, text: data.error ?? 'Could not save.' });
    else {
      setMsg({ ok: true, text: 'Saved.' });
      router.refresh();
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-border p-5 text-sm">
      <label className="flex items-start justify-between gap-3">
        <span>
          <span className="font-medium text-foreground">Free trials for new sign-ups</span>
          <span className="block text-xs text-muted-foreground">
            When on, anyone who signs up at wacrm.telesure.in starts a trial right away instead of waiting for you to activate them. Team
            members invited into a workspace are not affected.
          </span>
        </span>
        <Switch checked={enabled} onCheckedChange={setEnabled} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="block text-xs text-muted-foreground">Trial plan (its features and limits apply)</span>
          <select value={plan} onChange={(e) => setPlan(e.target.value)} className="h-9 w-full rounded-md border border-border bg-muted px-2">
            <option value="">Choose a plan</option>
            {plans.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="block text-xs text-muted-foreground">Length (days)</span>
          <Input value={days} onChange={(e) => setDays(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" />
        </label>
        <label className="space-y-1">
          <span className="block text-xs text-muted-foreground">Message billing during the trial</span>
          <select value={mode} onChange={(e) => setMode(e.target.value)} className="h-9 w-full rounded-md border border-border bg-muted px-2">
            <option value="byo_meta">Client pays Meta directly</option>
            <option value="wallet">Telesure wallet (client must recharge)</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="block text-xs text-muted-foreground">Template messages allowed (empty = no limit)</span>
          <Input value={cap} onChange={(e) => setCap(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" placeholder="e.g. 200" />
        </label>
      </div>
      <p className="text-xs text-muted-foreground">
        Tip: create a &quot;Trial&quot; plan in Plans with a price of ₹0 and tight limits; free plans are never offered for payment. When the trial
        ends the client sees &quot;Your plan has expired&quot; and can pick a paid plan in Billing.
      </p>
      <div className="flex items-center gap-3">
        <Button size="sm" onClick={() => void save()} disabled={busy}>
          Save trial settings
        </Button>
        {msg && <span className={msg.ok ? 'text-xs text-emerald-400' : 'text-xs text-red-400'}>{msg.text}</span>}
      </div>
    </div>
  );
}

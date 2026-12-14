'use client';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { STATUS_LABELS, SUBSCRIPTION_STATUSES } from '@/lib/platform/access';

export interface SubscriptionFormState {
  plan_code: string;
  status: string;
  billing_mode: string;
  billing_cycle: string;
  /** yyyy-mm-dd or '' */
  period_end: string;
  /** rupees as typed */
  credit_limit: string;
  notes: string;
}

export const SELECT_CLASS =
  'h-9 w-full rounded-md border border-border bg-muted px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring/50';

export function SubscriptionFields({
  value,
  onChange,
  plans,
}: {
  value: SubscriptionFormState;
  onChange: (next: SubscriptionFormState) => void;
  plans: { code: string; name: string; is_active: boolean }[];
}) {
  const set = (patch: Partial<SubscriptionFormState>) => onChange({ ...value, ...patch });
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor="sub-plan">Plan</Label>
        <select
          id="sub-plan"
          className={SELECT_CLASS}
          value={value.plan_code}
          onChange={(e) => set({ plan_code: e.target.value })}
        >
          <option value="">No plan</option>
          {plans
            .filter((p) => p.is_active || p.code === value.plan_code)
            .map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sub-status">Status</Label>
        <select
          id="sub-status"
          className={SELECT_CLASS}
          value={value.status}
          onChange={(e) => set({ status: e.target.value })}
        >
          {SUBSCRIPTION_STATUSES.map((s) => (
            <option key={s} value={s}>
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sub-mode">Message billing</Label>
        <select
          id="sub-mode"
          className={SELECT_CLASS}
          value={value.billing_mode}
          onChange={(e) => set({ billing_mode: e.target.value })}
        >
          <option value="byo_meta">Client pays Meta directly (plan fee only)</option>
          <option value="wallet">Prepaid wallet with Telesure rates</option>
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sub-cycle">Billing cycle</Label>
        <select
          id="sub-cycle"
          className={SELECT_CLASS}
          value={value.billing_cycle}
          onChange={(e) => set({ billing_cycle: e.target.value })}
        >
          <option value="monthly">Monthly</option>
          <option value="yearly">Yearly</option>
        </select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sub-end">Current period ends</Label>
        <Input
          id="sub-end"
          type="date"
          value={value.period_end}
          onChange={(e) => set({ period_end: e.target.value })}
          className="bg-muted"
        />
        <p className="text-xs text-muted-foreground">Leave empty for no end date. Access stops after this date.</p>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="sub-credit">Wallet credit limit (₹)</Label>
        <Input
          id="sub-credit"
          inputMode="decimal"
          value={value.credit_limit}
          onChange={(e) => set({ credit_limit: e.target.value })}
          placeholder="0"
          className="bg-muted"
          disabled={value.billing_mode !== 'wallet'}
        />
        <p className="text-xs text-muted-foreground">How far a wallet may go below zero. Used from the wallet milestone.</p>
      </div>
      <div className="space-y-1.5 sm:col-span-2">
        <Label htmlFor="sub-notes">Internal notes</Label>
        <textarea
          id="sub-notes"
          rows={2}
          value={value.notes}
          onChange={(e) => set({ notes: e.target.value })}
          className="w-full rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring/50"
        />
      </div>
    </div>
  );
}

/** The date input gives yyyy-mm-dd; store the end of that day in IST. */
export function periodEndToIso(dateOnly: string): string | null {
  if (!dateOnly) return null;
  return new Date(`${dateOnly}T23:59:59+05:30`).toISOString();
}

export function isoToDateInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 5.5 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

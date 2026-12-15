// ============================================================
// Account access (Telesure platform layer, migration 900).
//
// Pure helpers shared by the browser (dashboard gate) and the
// server (send gate, admin panel). The data comes from the SQL
// functions account_access() / my_account_access().
// ============================================================

export const SUBSCRIPTION_STATUSES = [
  'pending',
  'trialing',
  'active',
  'past_due',
  'suspended',
  'cancelled',
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** Stored status, plus 'expired' when an active/trial period has ended. */
export type EffectiveStatus = SubscriptionStatus | 'expired';

export const BILLING_MODES = ['byo_meta', 'wallet'] as const;
export type BillingMode = (typeof BILLING_MODES)[number];

export const BILLING_CYCLES = ['monthly', 'yearly'] as const;
export type BillingCycle = (typeof BILLING_CYCLES)[number];

export interface AccountAccess {
  account_id: string;
  status: EffectiveStatus;
  stored_status: SubscriptionStatus | null;
  plan_code: string | null;
  plan_name: string | null;
  billing_mode: BillingMode;
  billing_cycle: BillingCycle;
  period_end: string | null;
  /** period_end + 3 days: until then an ended active plan reads past_due. */
  grace_until?: string | null;
  features: Record<string, unknown>;
  limits: Record<string, unknown>;
  is_platform_admin?: boolean;
}

/**
 * Statuses that may use the panel and send messages. `past_due` is the
 * grace period after a missed renewal: still allowed, with a warning.
 */
const USABLE: ReadonlySet<EffectiveStatus> = new Set(['active', 'trialing', 'past_due']);

export function canUseAccount(status: EffectiveStatus | null | undefined): boolean {
  return status != null && USABLE.has(status);
}

export function isSubscriptionStatus(v: unknown): v is SubscriptionStatus {
  return typeof v === 'string' && (SUBSCRIPTION_STATUSES as readonly string[]).includes(v);
}

export function isBillingMode(v: unknown): v is BillingMode {
  return typeof v === 'string' && (BILLING_MODES as readonly string[]).includes(v);
}

export function isBillingCycle(v: unknown): v is BillingCycle {
  return typeof v === 'string' && (BILLING_CYCLES as readonly string[]).includes(v);
}

/** A feature is on only when the plan (or an override) sets it to true. */
export function hasFeature(access: Pick<AccountAccess, 'features'> | null, key: string): boolean {
  return access?.features?.[key] === true;
}

/** A numeric limit, or null when the plan sets none (unlimited). */
export function limitOf(access: Pick<AccountAccess, 'limits'> | null, key: string): number | null {
  const v = access?.limits?.[key];
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/** Human label for a status, for the admin panel and notices. */
export const STATUS_LABELS: Record<EffectiveStatus, string> = {
  pending: 'Pending activation',
  trialing: 'Trial',
  active: 'Active',
  past_due: 'Payment due',
  suspended: 'Suspended',
  cancelled: 'Cancelled',
  expired: 'Expired',
};

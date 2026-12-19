// Validation for /api/admin request bodies. Pure, so it's unit-tested.

import {
  isBillingCycle,
  isBillingMode,
  isSubscriptionStatus,
  type BillingCycle,
  type BillingMode,
  type SubscriptionStatus,
} from './access';
import { rupeesToPaise } from './money';

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PLAN_CODE_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;
export const FEATURE_KEYS = [
  'broadcasts',
  'scheduling',
  'retargeting',
  'click_tracking',
  'carousel',
  'store_integrations',
  'whatsapp_forms',
  'ad_conversions',
  'crm_integrations',
  'automations',
  'flows',
  'ai',
  'api',
  'teams',
  'reports',
  'ai_actions',
  'embedded_signup',
  'sequences',
  'growth_tools',
  'website_widget',
  'coexistence',
] as const;
export const LIMIT_KEYS = ['max_agents', 'max_contacts', 'max_numbers'] as const;
export const RATE_CATEGORIES = ['marketing', 'utility', 'authentication', 'service'] as const;
export const RATE_REGIONS = ['IN', 'default'] as const;

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** ISO date/time or empty → null; anything unparseable → undefined (invalid). */
function optionalDate(v: unknown): string | null | undefined {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string') return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export interface SubscriptionInput {
  plan_code: string | null;
  status: SubscriptionStatus;
  billing_mode: BillingMode;
  billing_cycle: BillingCycle;
  period_end: string | null;
  credit_limit_paise: number;
  notes: string | null;
}

/** Subscription fields shared by "create client" and "update client". */
export function parseSubscriptionInput(body: Record<string, unknown>): Result<SubscriptionInput> {
  const planCode = str(body.plan_code) || null;
  if (planCode && !PLAN_CODE_RE.test(planCode)) return { ok: false, error: 'Invalid plan' };
  if (!isSubscriptionStatus(body.status)) return { ok: false, error: 'Invalid status' };
  if (!isBillingMode(body.billing_mode)) return { ok: false, error: 'Invalid billing mode' };
  const cycle = body.billing_cycle ?? 'monthly';
  if (!isBillingCycle(cycle)) return { ok: false, error: 'Invalid billing cycle' };
  const periodEnd = optionalDate(body.period_end);
  if (periodEnd === undefined) return { ok: false, error: 'Invalid period end date' };
  if ((body.status === 'active' || body.status === 'trialing') && !planCode) {
    return { ok: false, error: 'Choose a plan before activating the account' };
  }
  const credit =
    body.credit_limit === undefined || body.credit_limit === '' ? 0 : rupeesToPaise(body.credit_limit);
  if (credit === null) return { ok: false, error: 'Invalid credit limit' };
  const notes = str(body.notes);
  return {
    ok: true,
    value: {
      plan_code: planCode,
      status: body.status,
      billing_mode: body.billing_mode,
      billing_cycle: cycle,
      period_end: periodEnd,
      credit_limit_paise: credit,
      notes: notes || null,
    },
  };
}

export interface NewClientInput {
  company_name: string;
  owner_name: string;
  owner_email: string;
  subscription: SubscriptionInput;
}

export function parseNewClientInput(body: unknown): Result<NewClientInput> {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid request' };
  const b = body as Record<string, unknown>;
  const company = str(b.company_name);
  const owner = str(b.owner_name);
  const email = str(b.owner_email).toLowerCase();
  if (company.length < 2 || company.length > 120) return { ok: false, error: 'Company name is required' };
  if (owner.length > 120) return { ok: false, error: 'Owner name is too long' };
  if (!EMAIL_RE.test(email)) return { ok: false, error: 'A valid owner email is required' };
  const sub = parseSubscriptionInput(b);
  if (!sub.ok) return sub;
  return { ok: true, value: { company_name: company, owner_name: owner, owner_email: email, subscription: sub.value } };
}

export interface PlanInput {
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

export function parsePlanInput(body: unknown): Result<PlanInput> {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid request' };
  const b = body as Record<string, unknown>;
  const code = str(b.code).toLowerCase();
  if (!PLAN_CODE_RE.test(code)) {
    return { ok: false, error: 'Plan code: 2–32 lowercase letters, digits, - or _' };
  }
  const name = str(b.name);
  if (!name || name.length > 60) return { ok: false, error: 'Plan name is required' };
  const monthly = rupeesToPaise(b.price_monthly);
  const yearly = rupeesToPaise(b.price_yearly);
  if (monthly === null || yearly === null) return { ok: false, error: 'Invalid price' };

  const featuresIn = (b.features ?? {}) as Record<string, unknown>;
  const features: Record<string, boolean> = {};
  for (const k of FEATURE_KEYS) features[k] = featuresIn[k] === true;

  const limitsIn = (b.limits ?? {}) as Record<string, unknown>;
  const limits: Record<string, number> = {};
  for (const k of LIMIT_KEYS) {
    const raw = limitsIn[k];
    if (raw === undefined || raw === null || raw === '') continue; // unlimited
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n > 10_000_000) return { ok: false, error: `Invalid ${k}` };
    limits[k] = n;
  }

  const rateIn = (b.rate_card ?? {}) as Record<string, Record<string, unknown>>;
  const rate_card: Record<string, Record<string, number>> = {};
  for (const region of RATE_REGIONS) {
    rate_card[region] = {};
    for (const cat of RATE_CATEGORIES) {
      const raw = rateIn?.[region]?.[cat];
      const n = raw === undefined || raw === '' ? 0 : Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        return { ok: false, error: `Invalid ${region} ${cat} rate` };
      }
      rate_card[region][cat] = Math.round(n * 10_000) / 10_000;
    }
  }

  const sort = Number(b.sort_order ?? 0);
  return {
    ok: true,
    value: {
      code,
      name,
      description: str(b.description) || null,
      price_monthly_paise: monthly,
      price_yearly_paise: yearly,
      features,
      limits,
      rate_card,
      is_active: b.is_active !== false,
      sort_order: Number.isFinite(sort) ? Math.trunc(sort) : 0,
    },
  };
}

export function parseEmail(v: unknown): Result<string> {
  const email = str(v).toLowerCase();
  return EMAIL_RE.test(email) ? { ok: true, value: email } : { ok: false, error: 'A valid email is required' };
}

export interface WalletAdjustInput {
  amount_paise: number;
  kind: 'topup' | 'adjustment';
  note: string;
}

/**
 * Admin wallet change. Top-ups must be positive; adjustments may be
 * negative (e.g. "-150" to correct a mistake). Note is required.
 */
export function parseWalletAdjustInput(body: unknown): Result<WalletAdjustInput> {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid request' };
  const b = body as Record<string, unknown>;
  const kind = b.kind === 'topup' || b.kind === 'adjustment' ? b.kind : null;
  if (!kind) return { ok: false, error: 'Choose top-up or adjustment' };
  const raw = typeof b.amount === 'number' ? String(b.amount) : str(b.amount);
  const negative = raw.startsWith('-');
  const paise = rupeesToPaise(negative ? raw.slice(1) : raw);
  if (paise === null || paise === 0) return { ok: false, error: 'Enter a non-zero amount' };
  if (paise > 100_000_000) return { ok: false, error: 'Amount is too large' };
  if (kind === 'topup' && negative) return { ok: false, error: 'A top-up must be positive' };
  const note = str(b.note);
  if (note.length < 3 || note.length > 200) return { ok: false, error: 'Add a short note (3–200 characters)' };
  return { ok: true, value: { amount_paise: negative ? -paise : paise, kind, note } };
}

export interface OfflineRenewalInput {
  plan_code: string;
  cycle: 'monthly' | 'yearly';
  base_paise: number;
  gst_paise: number;
  reference: string;
}

/** Offline renewal: amount is the ex-GST price received; GST 18% is added unless gst=false. */
export function parseOfflineRenewalInput(body: unknown): Result<OfflineRenewalInput> {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid request' };
  const b = body as Record<string, unknown>;
  const plan = str(b.plan_code);
  if (!PLAN_CODE_RE.test(plan)) return { ok: false, error: 'Choose a plan' };
  if (b.cycle !== 'monthly' && b.cycle !== 'yearly') return { ok: false, error: 'Choose monthly or yearly' };
  const base = rupeesToPaise(b.amount);
  if (base === null || base <= 0) return { ok: false, error: 'Enter the amount received (excl. GST)' };
  const reference = str(b.reference);
  if (reference.length < 3 || reference.length > 120) {
    return { ok: false, error: 'Add a payment reference (UTR, cheque no.)' };
  }
  const gst = b.gst === false ? 0 : Math.round(base * 0.18);
  return { ok: true, value: { plan_code: plan, cycle: b.cycle, base_paise: base, gst_paise: gst, reference } };
}

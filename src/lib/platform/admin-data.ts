// Server-only data access for the Telesure admin panel. Every function
// uses the service-role client and must only be called after
// requirePlatformAdmin() / getPlatformAdmin() succeeded.

import { supabaseAdmin } from '@/lib/automations/admin-client';
import type { BillingCycle, BillingMode, EffectiveStatus, SubscriptionStatus } from './access';
import type { NewClientInput, PlanInput, SubscriptionInput } from './admin-validation';
import { clearSendGateCache } from './send-gate';
import { clearFeatureCache } from './features';

export interface PlanRow {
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

export interface SubscriptionRow {
  account_id: string;
  plan_code: string | null;
  status: SubscriptionStatus;
  billing_mode: BillingMode;
  billing_cycle: BillingCycle;
  period_start: string | null;
  period_end: string | null;
  credit_limit_paise: number;
  notes: string | null;
  activated_at: string | null;
  created_at: string;
}

export interface ClientSummary {
  account_id: string;
  name: string;
  created_at: string;
  owner_email: string | null;
  owner_name: string | null;
  members: number;
  whatsapp_number_id: string | null;
  whatsapp_status: string | null;
  /** Telesure R5: every connected number (main first is not guaranteed). */
  whatsapp_numbers: { label: string | null; phone: string; status: string | null; is_default: boolean }[];
  subscription: SubscriptionRow | null;
  effective_status: EffectiveStatus;
}

export class AdminDataError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Mirrors account_access() in migration 903: 3-day grace for paid plans. */
export const GRACE_MS = 3 * 24 * 3600 * 1000;

export function effectiveStatus(
  sub: Pick<SubscriptionRow, 'status' | 'period_end'> | null,
  now: number = Date.now(),
): EffectiveStatus {
  if (!sub) return 'pending';
  const end = sub.period_end ? new Date(sub.period_end).getTime() : null;
  if (end === null || end >= now) return sub.status;
  if (sub.status === 'trialing') return 'expired';
  if (sub.status === 'active' || sub.status === 'past_due') {
    return end + GRACE_MS > now ? 'past_due' : 'expired';
  }
  return sub.status;
}

function must<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error) throw new AdminDataError(`${what}: ${res.error.message}`, 500);
  return res.data as T;
}

// ------------------------------------------------------------
// Plans
// ------------------------------------------------------------

export async function listPlans(): Promise<PlanRow[]> {
  const res = await supabaseAdmin().from('plans').select('*').order('sort_order').order('code');
  return must(res, 'Loading plans') as PlanRow[];
}

export async function upsertPlan(input: PlanInput): Promise<void> {
  const res = await supabaseAdmin().from('plans').upsert(input, { onConflict: 'code' });
  must(res, 'Saving plan');
}

// ------------------------------------------------------------
// Clients
// ------------------------------------------------------------

export async function listClients(): Promise<ClientSummary[]> {
  const db = supabaseAdmin();
  const [accounts, subs, profiles, configs] = await Promise.all([
    db.from('accounts').select('id, name, owner_user_id, created_at').order('created_at', { ascending: false }),
    db.from('account_subscriptions').select('*'),
    db.from('profiles').select('user_id, account_id, full_name, email'),
    db.from('whatsapp_config').select('account_id, phone_number_id, status, is_default, label, display_phone'),
  ]);
  const accountRows = must(accounts, 'Loading accounts') as {
    id: string;
    name: string;
    owner_user_id: string;
    created_at: string;
  }[];
  const subRows = must(subs, 'Loading subscriptions') as SubscriptionRow[];
  const profileRows = must(profiles, 'Loading members') as {
    user_id: string;
    account_id: string | null;
    full_name: string | null;
    email: string | null;
  }[];
  const configRows = must(configs, 'Loading WhatsApp settings') as {
    account_id: string;
    phone_number_id: string;
    status: string | null;
    is_default: boolean | null;
    label: string | null;
    display_phone: string | null;
  }[];

  const subBy = new Map(subRows.map((s) => [s.account_id, s]));
  // Telesure R5: the main number drives the status; all numbers are listed.
  const cfgBy = new Map(configRows.filter((c) => c.is_default !== false).map((c) => [c.account_id, c]));
  const numbersBy = new Map<string, { label: string | null; phone: string; status: string | null; is_default: boolean }[]>();
  for (const c of configRows) {
    const list = numbersBy.get(c.account_id) ?? [];
    list.push({ label: c.label, phone: c.display_phone || c.phone_number_id, status: c.status, is_default: c.is_default !== false });
    numbersBy.set(c.account_id, list);
  }
  const membersBy = new Map<string, number>();
  for (const p of profileRows) {
    if (p.account_id) membersBy.set(p.account_id, (membersBy.get(p.account_id) ?? 0) + 1);
  }
  const profileBy = new Map(profileRows.map((p) => [p.user_id, p]));

  return (
    accountRows
      // An account nobody belongs to is the leftover personal account of a
      // team member who joined another account: not a client.
      .filter((a) => (membersBy.get(a.id) ?? 0) > 0)
      .map((a) => {
        const sub = subBy.get(a.id) ?? null;
        const owner = profileBy.get(a.owner_user_id);
        const cfg = cfgBy.get(a.id);
        return {
          account_id: a.id,
          name: a.name,
          created_at: a.created_at,
          owner_email: owner?.email ?? null,
          owner_name: owner?.full_name ?? null,
          members: membersBy.get(a.id) ?? 0,
          whatsapp_number_id: cfg?.phone_number_id ?? null,
          whatsapp_status: cfg?.status ?? null,
          whatsapp_numbers: numbersBy.get(a.id) ?? [],
          subscription: sub,
          effective_status: effectiveStatus(sub),
        };
      })
  );
}

export async function getClient(accountId: string): Promise<ClientSummary | null> {
  const all = await listClients();
  return all.find((c) => c.account_id === accountId) ?? null;
}

export async function listClientMembers(
  accountId: string,
): Promise<{ email: string | null; full_name: string | null; role: string | null }[]> {
  const res = await supabaseAdmin()
    .from('profiles')
    .select('email, full_name, account_role')
    .eq('account_id', accountId)
    .order('created_at');
  return (must(res, 'Loading members') as { email: string | null; full_name: string | null; account_role: string | null }[]).map(
    (m) => ({ email: m.email, full_name: m.full_name, role: m.account_role }),
  );
}

function subscriptionPatch(sub: SubscriptionInput, previous: SubscriptionRow | null) {
  const becomingUsable =
    (sub.status === 'active' || sub.status === 'trialing') &&
    previous?.status !== 'active' &&
    previous?.status !== 'trialing';
  return {
    ...sub,
    ...(becomingUsable ? { activated_at: new Date().toISOString() } : {}),
    ...(becomingUsable && !previous?.period_start ? { period_start: new Date().toISOString() } : {}),
  };
}

export async function updateClient(
  accountId: string,
  input: { name?: string; subscription: SubscriptionInput },
): Promise<void> {
  const db = supabaseAdmin();
  const prev = must(
    await db.from('account_subscriptions').select('*').eq('account_id', accountId).maybeSingle(),
    'Loading subscription',
  ) as SubscriptionRow | null;
  const { data: acct } = await db.from('accounts').select('id').eq('id', accountId).maybeSingle();
  if (!acct) throw new AdminDataError('Client not found', 404);

  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length < 2 || name.length > 120) throw new AdminDataError('Company name is required');
    must(await db.from('accounts').update({ name }).eq('id', accountId), 'Renaming client');
  }
  must(
    await db
      .from('account_subscriptions')
      .upsert({ account_id: accountId, ...subscriptionPatch(input.subscription, prev) }, { onConflict: 'account_id' }),
    'Saving subscription',
  );
  clearSendGateCache();
  clearFeatureCache();
}

/** Link that signs the user in and opens the set-password page. */
function setPasswordUrl(origin: string, hashedToken: string, type: 'invite' | 'recovery'): string {
  const u = new URL('/auth/callback', origin);
  u.searchParams.set('token_hash', hashedToken);
  u.searchParams.set('type', type);
  u.searchParams.set('next', '/reset-password');
  return u.toString();
}

/**
 * Create a client: the owner's user (which, through the signup trigger,
 * creates the account and a pending subscription), then name the
 * account and apply the subscription. Returns a one-time link for the
 * owner to set their password, valid for Supabase's link lifetime.
 */
export async function createClientAccount(
  input: NewClientInput,
  origin: string,
): Promise<{ account_id: string; invite_url: string }> {
  const db = supabaseAdmin();
  const { data: existing } = await db
    .from('profiles')
    .select('user_id')
    .eq('email', input.owner_email)
    .maybeSingle();
  if (existing) throw new AdminDataError('A user with this email already exists', 409);

  const { data, error } = await db.auth.admin.generateLink({
    type: 'invite',
    email: input.owner_email,
    options: { data: { full_name: input.owner_name } },
  });
  if (error || !data?.user || !data.properties?.hashed_token) {
    throw new AdminDataError(`Creating the owner failed: ${error?.message ?? 'no link returned'}`, 500);
  }

  const { data: account, error: accErr } = await db
    .from('accounts')
    .select('id')
    .eq('owner_user_id', data.user.id)
    .maybeSingle();
  if (accErr || !account) {
    throw new AdminDataError('The owner was created but their account was not. Check the signup trigger.', 500);
  }

  await updateClient(account.id, { name: input.company_name, subscription: input.subscription });
  // Telesure R7: a client Telesure sets up isn't a self-serve trial, even if
  // trials were on when the signup trigger created the subscription.
  if (input.subscription.status !== 'trialing') {
    await db.from('account_subscriptions').update({ trial_started_at: null, converted_at: null, trial_reminders: [] }).eq('account_id', account.id);
  }
  return {
    account_id: account.id,
    invite_url: setPasswordUrl(origin, data.properties.hashed_token, 'invite'),
  };
}

/** Fresh set-password link for a client's owner (e.g. the first one expired). */
export async function ownerAccessLink(accountId: string, origin: string): Promise<string> {
  const db = supabaseAdmin();
  const { data: acct } = await db.from('accounts').select('owner_user_id').eq('id', accountId).maybeSingle();
  if (!acct) throw new AdminDataError('Client not found', 404);
  const { data: owner } = await db.from('profiles').select('email').eq('user_id', acct.owner_user_id).maybeSingle();
  if (!owner?.email) throw new AdminDataError('The owner has no email address', 400);
  const { data, error } = await db.auth.admin.generateLink({ type: 'recovery', email: owner.email });
  if (error || !data?.properties?.hashed_token) {
    throw new AdminDataError(`Creating the link failed: ${error?.message ?? 'no link returned'}`, 500);
  }
  return setPasswordUrl(origin, data.properties.hashed_token, 'recovery');
}

// ------------------------------------------------------------
// Staff
// ------------------------------------------------------------

export async function listStaff(): Promise<{ user_id: string; email: string; created_at: string }[]> {
  const res = await supabaseAdmin().from('platform_admins').select('user_id, email, created_at').order('created_at');
  return must(res, 'Loading staff') as { user_id: string; email: string; created_at: string }[];
}

/** Staff must already have a WACRM login (any account). */
export async function addStaff(email: string, addedBy: string): Promise<void> {
  const db = supabaseAdmin();
  const { data: profile } = await db.from('profiles').select('user_id, email').eq('email', email).maybeSingle();
  if (!profile) throw new AdminDataError('No WACRM user with this email. They need to sign in once first.', 404);
  must(
    await db
      .from('platform_admins')
      .upsert({ user_id: profile.user_id, email: profile.email ?? email, added_by: addedBy }, { onConflict: 'user_id' }),
    'Adding staff',
  );
}

export async function removeStaff(userId: string, actingUserId: string): Promise<void> {
  if (userId === actingUserId) throw new AdminDataError('You cannot remove yourself');
  must(await supabaseAdmin().from('platform_admins').delete().eq('user_id', userId), 'Removing staff');
}

// ------------------------------------------------------------
// Wallet
// ------------------------------------------------------------

export interface WalletTxnRow {
  id: string;
  kind: string;
  amount_paise: number;
  balance_after: number;
  description: string | null;
  created_at: string;
}

export async function getClientWallet(
  accountId: string,
): Promise<{ balance_paise: number; transactions: WalletTxnRow[]; month_spend_paise: number }> {
  const db = supabaseAdmin();
  const monthStart = new Date(Date.now() + 5.5 * 3600_000);
  const from = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth(), 1) - 5.5 * 3600_000);
  const [wallet, txns, charges] = await Promise.all([
    db.from('account_wallets').select('balance_paise').eq('account_id', accountId).maybeSingle(),
    db
      .from('wallet_transactions')
      .select('id, kind, amount_paise, balance_after, description, created_at')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(20),
    db
      .from('wallet_transactions')
      .select('amount_paise')
      .eq('account_id', accountId)
      .eq('kind', 'message_charge')
      .gte('created_at', from.toISOString()),
  ]);
  const balance = Number((must(wallet, 'Loading wallet') as { balance_paise: number } | null)?.balance_paise ?? 0);
  const spend = (must(charges, 'Loading spend') as { amount_paise: number }[]).reduce(
    (s, r) => s - Number(r.amount_paise),
    0,
  );
  return {
    balance_paise: balance,
    transactions: (must(txns, 'Loading wallet history') as WalletTxnRow[]).map((t) => ({
      ...t,
      amount_paise: Number(t.amount_paise),
      balance_after: Number(t.balance_after),
    })),
    month_spend_paise: spend,
  };
}

/** Manual credit (top-up) or signed adjustment by Telesure staff. */
export async function adjustClientWallet(
  accountId: string,
  input: { amount_paise: number; kind: 'topup' | 'adjustment'; note: string },
  actorUserId: string,
): Promise<void> {
  const db = supabaseAdmin();
  const { data: acct } = await db.from('accounts').select('id').eq('id', accountId).maybeSingle();
  if (!acct) throw new AdminDataError('Client not found', 404);
  must(
    await db.rpc('wallet_apply', {
      p_account_id: accountId,
      p_kind: input.kind,
      p_amount_paise: input.amount_paise,
      p_description: input.note,
      p_reference: null,
      p_created_by: actorUserId,
    }),
    'Updating wallet',
  );
  clearSendGateCache();
}

// ------------------------------------------------------------
// Payments and offline renewals
// ------------------------------------------------------------

export interface PaymentRow {
  id: string;
  purpose: string;
  provider: string;
  status: string;
  base_paise: number;
  gst_paise: number;
  total_paise: number;
  plan_code: string | null;
  billing_cycle: string | null;
  reference: string | null;
  razorpay_payment_id: string | null;
  period_end: string | null;
  paid_at: string | null;
  created_at: string;
}

export async function listClientPayments(accountId: string): Promise<PaymentRow[]> {
  const res = await supabaseAdmin()
    .from('payment_orders')
    .select(
      'id, purpose, provider, status, base_paise, gst_paise, total_paise, plan_code, billing_cycle, reference, razorpay_payment_id, period_end, paid_at, created_at',
    )
    .eq('account_id', accountId)
    .eq('status', 'paid')
    .order('created_at', { ascending: false })
    .limit(20);
  return must(res, 'Loading payments') as PaymentRow[];
}

export async function recordOfflineRenewal(
  accountId: string,
  input: { plan_code: string; cycle: 'monthly' | 'yearly'; base_paise: number; gst_paise: number; reference: string },
  actorUserId: string,
): Promise<{ period_end: string | null }> {
  const db = supabaseAdmin();
  const { data: plan } = await db.from('plans').select('code').eq('code', input.plan_code).maybeSingle();
  if (!plan) throw new AdminDataError('Unknown plan');
  const res = await db.rpc('record_offline_renewal', {
    p_account_id: accountId,
    p_plan_code: input.plan_code,
    p_cycle: input.cycle,
    p_base_paise: input.base_paise,
    p_gst_paise: input.gst_paise,
    p_reference: input.reference,
    p_actor: actorUserId,
  });
  const row = must(res, 'Recording renewal') as { period_end: string | null };
  clearSendGateCache();
  clearFeatureCache();
  return { period_end: row?.period_end ?? null };
}

// ------------------------------------------------------------
// Company (seller) settings and invoices
// ------------------------------------------------------------

export interface CompanySettings {
  legal_name: string | null;
  trade_name: string | null;
  gstin: string | null;
  pan: string | null;
  address: string | null;
  state_code: string | null;
  email: string | null;
  phone: string | null;
  invoice_prefix: string;
  sac_code: string;
  invoice_notes: string | null;
}

export async function getCompanySettings(): Promise<CompanySettings> {
  const res = await supabaseAdmin().from('platform_settings').select('*').eq('id', 1).maybeSingle();
  return (must(res, 'Loading settings') as CompanySettings | null) ?? {
    legal_name: null,
    trade_name: null,
    gstin: null,
    pan: null,
    address: null,
    state_code: null,
    email: null,
    phone: null,
    invoice_prefix: 'TEL',
    sac_code: '998314',
    invoice_notes: null,
  };
}

export async function saveCompanySettings(values: Record<string, string | null>): Promise<void> {
  must(
    await supabaseAdmin()
      .from('platform_settings')
      .upsert({ id: 1, ...values, updated_at: new Date().toISOString() }, { onConflict: 'id' }),
    'Saving settings',
  );
}

export async function issueMissingInvoices(): Promise<number> {
  const res = await supabaseAdmin().rpc('issue_missing_invoices');
  return Number(must(res, 'Issuing invoices') ?? 0);
}

export interface InvoiceSummary {
  id: string;
  number: string;
  issued_at: string;
  total_paise: number;
}

export async function listClientInvoices(accountId: string): Promise<InvoiceSummary[]> {
  const res = await supabaseAdmin()
    .from('invoices')
    .select('id, number, issued_at, total_paise')
    .eq('account_id', accountId)
    .order('issued_at', { ascending: false })
    .limit(24);
  return must(res, 'Loading invoices') as InvoiceSummary[];
}

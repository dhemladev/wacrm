// Server-only. Stops WhatsApp sends from accounts Telesure hasn't
// activated, or has suspended / let expire.
//
// Called from meta-api's single `/messages` choke point, which knows
// only the sending phone_number_id. whatsapp_config.phone_number_id is
// unique (migration 013), so it maps to exactly one account.

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { canUseAccount, type EffectiveStatus } from './access';

export class AccountInactiveError extends Error {
  readonly status: EffectiveStatus;
  constructor(status: EffectiveStatus) {
    super(
      status === 'pending'
        ? 'This account is waiting for activation by Telesure. Messages cannot be sent yet.'
        : `This account is ${status}. Messages cannot be sent until it is reactivated by Telesure.`,
    );
    this.name = 'AccountInactiveError';
    this.status = status;
  }
}

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { status: EffectiveStatus | 'unknown'; at: number }>();

/** Clear cached statuses, e.g. right after an admin changes one. */
export function clearSendGateCache(): void {
  cache.clear();
  walletCache.clear();
  accountByPhone.clear();
}

export class WalletEmptyError extends Error {
  constructor() {
    super(
      'Your Telesure wallet balance has run out. Template messages and broadcasts are paused until it is recharged; replies to customers still work.',
    );
    this.name = 'WalletEmptyError';
  }
}

// Wallet balances move with every delivered message, so cache briefly.
const WALLET_TTL_MS = 10_000;
const walletCache = new Map<string, { canSend: boolean; at: number }>();
const accountByPhone = new Map<string, { accountId: string | null; at: number }>();

async function accountForPhone(phoneNumberId: string): Promise<string | null> {
  const hit = accountByPhone.get(phoneNumberId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.accountId;
  const { data, error } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', phoneNumberId)
    .maybeSingle();
  if (error) throw new Error(`wallet gate: config lookup failed: ${error.message}`);
  const accountId = (data?.account_id as string | undefined) ?? null;
  accountByPhone.set(phoneNumberId, { accountId, at: Date.now() });
  return accountId;
}

/**
 * Template messages are business-initiated and charged, so a
 * wallet-billed account whose balance is at or below minus its credit
 * limit can't send them. Free-form replies don't call this. Fails
 * closed like the status gate. Skipped without Supabase configured.
 */
export async function assertTemplateSendAllowed(phoneNumberId: string): Promise<void> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
  const accountId = await accountForPhone(phoneNumberId);
  if (!accountId) return;
  const hit = walletCache.get(accountId);
  let canSend: boolean;
  if (hit && Date.now() - hit.at < WALLET_TTL_MS) {
    canSend = hit.canSend;
  } else {
    const { data, error } = await supabaseAdmin().rpc('account_wallet_state', { p_account_id: accountId });
    if (error) throw new Error(`wallet gate: state lookup failed: ${error.message}`);
    canSend = (data as { can_send_templates?: boolean } | null)?.can_send_templates !== false;
    walletCache.set(accountId, { canSend, at: Date.now() });
  }
  if (!canSend) throw new WalletEmptyError();
}

async function lookupStatus(phoneNumberId: string): Promise<EffectiveStatus | 'unknown'> {
  const db = supabaseAdmin();
  const { data: cfg, error } = await db
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', phoneNumberId)
    .maybeSingle();
  if (error) throw new Error(`send gate: config lookup failed: ${error.message}`);
  // A number not saved in any account (e.g. a test call) isn't ours to gate.
  if (!cfg?.account_id) return 'unknown';
  const { data: access, error: accErr } = await db.rpc('account_access', {
    p_account_id: cfg.account_id,
  });
  if (accErr) throw new Error(`send gate: access lookup failed: ${accErr.message}`);
  return ((access as { status?: EffectiveStatus } | null)?.status ?? 'pending') as EffectiveStatus;
}

/**
 * Throws {@link AccountInactiveError} when the number's account may not
 * send. Fails closed: a lookup error throws too, so a database outage
 * can't let a suspended account send.
 *
 * Skipped when Supabase isn't configured (unit tests of meta-api).
 */
export async function assertSendingAllowed(phoneNumberId: string): Promise<void> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
  const hit = cache.get(phoneNumberId);
  let status: EffectiveStatus | 'unknown';
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    status = hit.status;
  } else {
    status = await lookupStatus(phoneNumberId);
    cache.set(phoneNumberId, { status, at: Date.now() });
  }
  if (status === 'unknown') return;
  if (!canUseAccount(status)) throw new AccountInactiveError(status);
}

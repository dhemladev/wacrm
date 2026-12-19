// Server-only. Plan feature checks for code that runs without a user
// request in front of it (webhook automations, flows, AI auto-reply,
// schedulers, the public API). The database enforces the same plan on
// writes (migration 901); this stops features the plan no longer
// includes from running.

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { canUseAccount, hasFeature, type AccountAccess } from './access';

export type PlanFeature =
  | 'broadcasts'
  | 'scheduling'
  | 'retargeting'
  | 'click_tracking'
  | 'carousel'
  | 'store_integrations'
  | 'whatsapp_forms'
  | 'ad_conversions'
  | 'crm_integrations'
  | 'automations'
  | 'flows'
  | 'ai'
  | 'api'
  | 'teams'
  | 'reports'
  | 'ai_actions'
  | 'embedded_signup'
  | 'sequences'
  | 'growth_tools'
  | 'website_widget'
  | 'coexistence';

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { access: AccountAccess | null; at: number }>();

export function clearFeatureCache(): void {
  cache.clear();
}

async function loadAccess(accountId: string): Promise<AccountAccess | null> {
  const hit = cache.get(accountId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.access;
  const { data, error } = await supabaseAdmin().rpc('account_access', { p_account_id: accountId });
  if (error) throw new Error(error.message);
  const access = (data as AccountAccess | null) ?? null;
  cache.set(accountId, { access, at: Date.now() });
  return access;
}

/**
 * Whether the account is usable and its plan includes `feature`.
 *
 * Fails OPEN on a lookup error: an entitlement check must not take a
 * client's automations down during a database hiccup. (Sending itself
 * is gated fail-closed in send-gate.ts.) Skipped (true) when Supabase
 * isn't configured, as in unit tests.
 */
export async function accountHasFeature(accountId: string, feature: PlanFeature): Promise<boolean> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return true;
  try {
    const access = await loadAccess(accountId);
    return access !== null && canUseAccount(access.status) && hasFeature(access, feature);
  } catch (err) {
    console.error('[platform] feature lookup failed, allowing:', feature, err instanceof Error ? err.message : err);
    return true;
  }
}

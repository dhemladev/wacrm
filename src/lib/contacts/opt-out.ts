import type { SupabaseClient } from '@supabase/supabase-js';
import { sanitizePhoneForMeta } from '@/lib/whatsapp/phone-utils';

// ------------------------------------------------------------
// WhatsApp opt-out (STOP / START).
//
// Stored as a reserved per-account tag rather than a column, so it
// needs no migration and shows up everywhere tags already do (inbox,
// contacts list, segment filters, `tag_added` automations). The tag is
// created on first use. Tag names are not unique in the schema, so
// every lookup matches ALL tags with this name in the account.
//
// Opted-out contacts are skipped by broadcasts and by automation
// `send_template` steps (business-initiated messages). Replies inside
// the customer-service window are still allowed: a customer who wrote
// STOP and later asks a question can be answered.
// ------------------------------------------------------------

export const OPT_OUT_TAG_NAME = 'opted-out';
const OPT_OUT_TAG_COLOR = '#ef4444';

const STOP_KEYWORDS = new Set([
  'STOP',
  'STOP ALL',
  'STOPALL',
  'UNSUBSCRIBE',
  'OPT OUT',
  'OPTOUT',
  'OPT-OUT',
]);

const START_KEYWORDS = new Set([
  'START',
  'UNSTOP',
  'SUBSCRIBE',
  'OPT IN',
  'OPTIN',
  'OPT-IN',
]);

export type OptKeyword = 'stop' | 'start';

/**
 * Classify an inbound text as an opt-out / opt-in keyword. Only an
 * exact whole-message match counts ("stop", "STOP!", " Unsubscribe "),
 * so "please don't stop" or "stop my order" are ordinary messages.
 */
export function classifyOptKeyword(text: string | null | undefined): OptKeyword | null {
  if (!text) return null;
  const normalized = text
    .trim()
    .replace(/[\s.!?,;:'"*_~]+$/u, '')
    .replace(/^[\s'"*_~]+/u, '')
    .replace(/\s+/gu, ' ')
    .toUpperCase();
  if (!normalized || normalized.length > 20) return null;
  if (STOP_KEYWORDS.has(normalized)) return 'stop';
  if (START_KEYWORDS.has(normalized)) return 'start';
  return null;
}

async function findOptOutTagIds(db: SupabaseClient, accountId: string): Promise<string[]> {
  const { data, error } = await db
    .from('tags')
    .select('id')
    .eq('account_id', accountId)
    .ilike('name', OPT_OUT_TAG_NAME)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`opt-out tag lookup failed: ${error.message}`);
  return (data ?? []).map((r: { id: string }) => r.id);
}

async function getOrCreateOptOutTagId(
  db: SupabaseClient,
  accountId: string,
  userId: string,
): Promise<string> {
  const existing = await findOptOutTagIds(db, accountId);
  if (existing.length > 0) return existing[0];
  const { data, error } = await db
    .from('tags')
    .insert({
      account_id: accountId,
      user_id: userId,
      name: OPT_OUT_TAG_NAME,
      color: OPT_OUT_TAG_COLOR,
    })
    .select('id')
    .single();
  if (error || !data) throw new Error(`opt-out tag create failed: ${error?.message}`);
  return data.id as string;
}

/** Whether a contact currently carries the opt-out tag. */
export async function isContactOptedOut(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<boolean> {
  const tagIds = await findOptOutTagIds(db, accountId);
  if (tagIds.length === 0) return false;
  // contact_tags has no account_id; the tag ids are already scoped.
  const { count, error } = await db
    .from('contact_tags')
    .select('id', { count: 'exact', head: true })
    .eq('contact_id', contactId)
    .in('tag_id', tagIds);
  if (error) throw new Error(`opt-out check failed: ${error.message}`);
  return (count ?? 0) > 0;
}

/** Contact ids in the account that are opted out. */
export async function getOptedOutContactIds(
  db: SupabaseClient,
  accountId: string,
): Promise<Set<string>> {
  const tagIds = await findOptOutTagIds(db, accountId);
  if (tagIds.length === 0) return new Set();
  const { data, error } = await db
    .from('contact_tags')
    .select('contact_id')
    .in('tag_id', tagIds);
  if (error) throw new Error(`opt-out list failed: ${error.message}`);
  return new Set((data ?? []).map((r: { contact_id: string }) => r.contact_id));
}

/**
 * Digits-only phone numbers of the account's opted-out contacts, for
 * send paths that only know the recipient's phone (broadcasts).
 */
export async function getOptedOutPhones(
  db: SupabaseClient,
  accountId: string,
): Promise<Set<string>> {
  const ids = [...(await getOptedOutContactIds(db, accountId))];
  const phones = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await db
      .from('contacts')
      .select('phone')
      .eq('account_id', accountId)
      .in('id', ids.slice(i, i + 500));
    if (error) throw new Error(`opt-out phone lookup failed: ${error.message}`);
    for (const row of (data ?? []) as { phone: string | null }[]) {
      const digits = sanitizePhoneForMeta(row.phone ?? '');
      if (digits) phones.add(digits);
    }
  }
  return phones;
}

/**
 * Whether a phone is in a set from {@link getOptedOutPhones}. Compares
 * digits only, so "+91 98765 43210" and "919876543210" match.
 */
export function isPhoneOptedOut(optedOut: Set<string>, phone: string): boolean {
  const digits = sanitizePhoneForMeta(phone);
  return digits !== '' && optedOut.has(digits);
}

/**
 * Apply a STOP / START for a contact. Returns whether anything changed,
 * so the caller only confirms a real state change (a repeated STOP is
 * acknowledged once, not on every message).
 */
export async function setContactOptOut(
  db: SupabaseClient,
  args: { accountId: string; userId: string; contactId: string; optedOut: boolean },
): Promise<boolean> {
  if (args.optedOut) {
    const tagId = await getOrCreateOptOutTagId(db, args.accountId, args.userId);
    const { error } = await db
      .from('contact_tags')
      .insert({ contact_id: args.contactId, tag_id: tagId });
    if (error?.code === '23505') return false;
    if (error) throw new Error(`opt-out tag add failed: ${error.message}`);
    return true;
  }
  const tagIds = await findOptOutTagIds(db, args.accountId);
  if (tagIds.length === 0) return false;
  const { data, error } = await db
    .from('contact_tags')
    .delete()
    .eq('contact_id', args.contactId)
    .in('tag_id', tagIds)
    .select('id');
  if (error) throw new Error(`opt-out tag remove failed: ${error.message}`);
  return (data ?? []).length > 0;
}

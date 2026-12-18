// ============================================================
// Apply an incoming lead (Telesure R4 M3). Server only.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { runAutomationsForTrigger } from '@/lib/automations/engine';
import { findExistingContact } from '@/lib/contacts/dedupe';
import { addContactTagIfAbsent } from '@/lib/contacts/tag-write';
import { toWhatsAppPhone } from '@/lib/commerce/events';
import type { InboundLead } from './inbound';

export interface InboundWebhookRow {
  id: string;
  account_id: string;
  name: string;
  tag_ids: string[];
}

export class InboundLeadError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

async function accountOwner(db: SupabaseClient, accountId: string): Promise<string | null> {
  const { data } = await db.from('accounts').select('owner_user_id').eq('id', accountId).maybeSingle();
  return (data as { owner_user_id?: string } | null)?.owner_user_id ?? null;
}

/** The plan's contact limit applies to leads pushed in from outside, like imports. */
async function assertContactRoom(db: SupabaseClient, accountId: string): Promise<void> {
  const { data: limit } = await db.rpc('account_limit', { p_account_id: accountId, p_limit: 'max_contacts' });
  if (typeof limit !== 'number' || limit < 0) return;
  const { count } = await db.from('contacts').select('id', { count: 'exact', head: true }).eq('account_id', accountId);
  if ((count ?? 0) >= limit) {
    throw new InboundLeadError(`Contact limit reached (${limit}) for this plan. Contact Telesure to upgrade.`, 403);
  }
}

async function tagIdsFor(db: SupabaseClient, accountId: string, ownerId: string, names: string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const { data } = await db.from('tags').select('id, name').eq('account_id', accountId);
  const byName = new Map(((data ?? []) as { id: string; name: string }[]).map((t) => [t.name.toLowerCase(), t.id]));
  const ids: string[] = [];
  for (const name of names) {
    const found = byName.get(name.toLowerCase());
    if (found) {
      ids.push(found);
      continue;
    }
    const { data: created } = await db
      .from('tags')
      .insert({ account_id: accountId, user_id: ownerId, name })
      .select('id')
      .maybeSingle();
    if (created) {
      ids.push((created as { id: string }).id);
      byName.set(name.toLowerCase(), (created as { id: string }).id);
    }
  }
  return ids;
}

export async function handleInboundLead(
  hook: InboundWebhookRow,
  lead: InboundLead,
  db: SupabaseClient = supabaseAdmin(),
): Promise<{ contactId: string; created: boolean }> {
  const accountId = hook.account_id;
  const phone = toWhatsAppPhone(lead.phone);
  if (!phone) throw new InboundLeadError('The phone number does not look valid. Include the country code, e.g. +919876543210.');
  const ownerId = await accountOwner(db, accountId);
  if (!ownerId) throw new InboundLeadError('Account not found', 404);

  let contactId: string;
  let created = false;
  const existing = await findExistingContact(db, accountId, phone);
  if (existing) {
    contactId = existing.id;
    const patch: Record<string, string> = {};
    const currentName = (existing as { name?: string | null }).name ?? '';
    // Fill a missing name, never overwrite one the team typed.
    const nameIsJustPhone = currentName.replace(/[\s+()-]/g, '').replace(/^0+/, '') !== '' && /^[\d\s+()-]+$/.test(currentName);
    if (lead.name && (!currentName.trim() || nameIsJustPhone)) {
      patch.name = lead.name.slice(0, 200);
    }
    if (lead.email && !(existing as { email?: string | null }).email) patch.email = lead.email;
    if (Object.keys(patch).length > 0) {
      await db.from('contacts').update(patch).eq('id', contactId).eq('account_id', accountId);
    }
  } else {
    await assertContactRoom(db, accountId);
    const { data, error } = await db
      .from('contacts')
      .insert({
        account_id: accountId,
        user_id: ownerId,
        phone: `+${phone}`,
        name: lead.name?.slice(0, 200) || `+${phone}`,
        email: lead.email,
      })
      .select('id')
      .single();
    if (error || !data) {
      const again = error?.code === '23505' ? await findExistingContact(db, accountId, phone) : null;
      if (!again) throw new InboundLeadError('Could not save the contact.', 500);
      contactId = again.id;
    } else {
      contactId = (data as { id: string }).id;
      created = true;
    }
  }

  // Custom fields: only the account's existing fields, matched by name.
  const fieldNames = Object.keys(lead.fields);
  if (fieldNames.length > 0) {
    const { data: defs } = await db.from('custom_fields').select('id, field_name').eq('account_id', accountId);
    const byName = new Map(((defs ?? []) as { id: string; field_name: string }[]).map((f) => [f.field_name.toLowerCase(), f.id]));
    for (const [name, value] of Object.entries(lead.fields)) {
      const id = byName.get(name.toLowerCase());
      if (!id) continue;
      await db
        .from('contact_custom_values')
        .upsert({ contact_id: contactId, custom_field_id: id, value }, { onConflict: 'contact_id,custom_field_id' });
    }
  }

  // Tags: the webhook's own tags plus any sent by name.
  const tagIds = [...new Set([...(hook.tag_ids ?? []), ...(await tagIdsFor(db, accountId, ownerId, lead.tags))])];
  for (const tagId of tagIds) {
    try {
      const added = await addContactTagIfAbsent(db, { accountId, contactId, tagId });
      if (added) {
        await runAutomationsForTrigger({ accountId, triggerType: 'tag_added', contactId, context: { tag_id: tagId } });
      }
    } catch (err) {
      console.warn('[inbound] tag skipped', err instanceof Error ? err.message : err);
    }
  }

  if (created) {
    await runAutomationsForTrigger({ accountId, triggerType: 'new_contact_created', contactId, context: {} });
  }
  await runAutomationsForTrigger({
    accountId,
    triggerType: 'webhook_received',
    contactId,
    context: { vars: { ...lead.vars, webhook_name: hook.name }, inbound_webhook_id: hook.id },
  });
  return { contactId, created };
}

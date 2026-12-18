// ============================================================
// Telesure R6: move a workspace to a new WhatsApp Business Account.
//
// checkMove() validates the new WABA, token and number mapping and says
// what will happen. runMove() then subscribes the app, registers the
// numbers, copies templates to the new WABA and calls the
// move_whatsapp_account RPC (migration 918), which switches every
// number row in place so chats keep their history.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  listWabaPhoneNumbers,
  listWabaTemplates,
  registerPhoneNumber,
  submitMessageTemplate,
  subscribeWabaToApp,
} from '@/lib/whatsapp/meta-api';
import { explainMetaError } from '@/lib/whatsapp/meta-error-explain';
import { isNumericMetaId } from '@/lib/whatsapp/waba-pairing';
import { encrypt } from '@/lib/whatsapp/encryption';
import { buildMetaTemplatePayload } from '@/lib/whatsapp/template-components';
import { ensureMediaHeaderHandle } from '@/lib/whatsapp/template-header-handle';
import { normalizeStatus } from '@/lib/whatsapp/template-status-normalize';
import { explainTemplateError } from '@/lib/whatsapp/template-errors';
import { isTemplatesDryRun } from '@/lib/whatsapp/template-route-helpers';
import { mergeLinkDestinations } from '@/lib/links/short-links';
import type { TemplatePayload } from '@/lib/whatsapp/template-validators';

export interface MoveInput {
  waba_id: string;
  access_token: string;
  pin: string | null;
  /** One entry per current number: the new Phone number ID, or null to remove it. */
  numbers: { config_id: string; phone_number_id: string | null }[];
}

export class MoveError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/** Parse and sanity-check the request body. */
export function parseMoveInput(raw: unknown): MoveInput {
  const b = (raw ?? {}) as Record<string, unknown>;
  const waba = typeof b.waba_id === 'string' ? b.waba_id.trim() : '';
  const token = typeof b.access_token === 'string' ? b.access_token.trim() : '';
  const pin = typeof b.pin === 'string' && b.pin.trim() ? b.pin.trim() : null;
  if (!isNumericMetaId(waba)) throw new MoveError('Enter the new WABA ID (digits only).');
  if (token.length < 20) throw new MoveError('Paste the access token for the new WhatsApp Business Account.');
  if (pin !== null && !/^\d{6}$/.test(pin)) throw new MoveError('The two-step PIN is 6 digits.');
  const list = Array.isArray(b.numbers) ? b.numbers : [];
  const numbers = list.map((n) => {
    const r = (n ?? {}) as Record<string, unknown>;
    const configId = typeof r.config_id === 'string' ? r.config_id : '';
    const phone = typeof r.phone_number_id === 'string' && r.phone_number_id.trim() ? r.phone_number_id.trim() : null;
    if (!configId) throw new MoveError('Each number needs its id.');
    if (phone !== null && !isNumericMetaId(phone)) throw new MoveError('New Phone number IDs are digits only.');
    return { config_id: configId, phone_number_id: phone };
  });
  const chosen = numbers.map((n) => n.phone_number_id).filter(Boolean);
  if (new Set(chosen).size !== chosen.length) throw new MoveError('Each new number can be used only once.');
  return { waba_id: waba, access_token: token, pin, numbers };
}

interface ConfigRow {
  id: string;
  label: string | null;
  display_phone: string | null;
  phone_number_id: string;
  waba_id: string | null;
  is_default: boolean;
}

interface TemplateRow {
  id: string;
  name: string;
  language: string;
  category: TemplatePayload['category'];
  status: string | null;
  meta_template_id: string | null;
  header_type: TemplatePayload['header_type'] | null;
  header_content: string | null;
  header_media_url: string | null;
  header_handle: string | null;
  body_text: string;
  footer_text: string | null;
  buttons: TemplatePayload['buttons'] | null;
  link_destinations: Record<string, string> | null;
  sample_values: TemplatePayload['sample_values'] | null;
  carousel_cards: TemplatePayload['carousel_cards'] | null;
}

export interface MoveCheck {
  oldWabaId: string | null;
  numbers: {
    config_id: string;
    label: string | null;
    old_phone: string;
    is_default: boolean;
    remove: boolean;
    new_phone_number_id: string | null;
    new_display_phone: string | null;
  }[];
  templatesToCopy: { id: string; name: string; language: string }[];
  templatesAlreadyThere: { id: string; name: string; language: string }[];
  formsToRepublish: number;
  adsToReconnect: boolean;
}

/** Templates worth carrying over: ones Meta knows about and has not rejected. */
export function shouldCopyTemplate(t: Pick<TemplateRow, 'status' | 'meta_template_id'>): boolean {
  if (!t.meta_template_id) return false;
  const s = (t.status ?? '').toUpperCase();
  return !['REJECTED', 'DISABLED', 'DELETED', 'DRAFT'].includes(s);
}

/** Rebuild the submit payload from a stored template row. */
export function payloadFromRow(t: TemplateRow): TemplatePayload {
  return {
    name: t.name,
    category: t.category,
    language: t.language,
    header_type: t.header_type ?? undefined,
    header_content: t.header_content ?? undefined,
    header_media_url: t.header_media_url ?? undefined,
    // Upload the sample again with the new token when we still have it.
    header_handle: t.header_media_url ? undefined : t.header_handle ?? undefined,
    body_text: t.body_text,
    footer_text: t.footer_text ?? undefined,
    buttons: t.buttons ? mergeLinkDestinations(t.buttons, t.link_destinations) : undefined,
    sample_values: t.sample_values ?? undefined,
    carousel_cards: t.carousel_cards?.length
      ? t.carousel_cards.map((c) => ({ ...c, header_handle: c.media_url ? undefined : c.header_handle }))
      : undefined,
  };
}

export async function checkMove(db: SupabaseClient, accountId: string, input: MoveInput): Promise<MoveCheck> {
  const { data: configs } = await db
    .from('whatsapp_config')
    .select('id, label, display_phone, phone_number_id, waba_id, is_default')
    .eq('account_id', accountId);
  const rows = (configs ?? []) as ConfigRow[];
  const main = rows.find((r) => r.is_default);
  if (!main) throw new MoveError('Connect WhatsApp before moving it.');
  if (main.waba_id === input.waba_id) throw new MoveError('This workspace already uses that WhatsApp Business Account.');

  const byId = new Map(input.numbers.map((n) => [n.config_id, n.phone_number_id]));
  for (const r of rows) {
    if (!byId.has(r.id)) throw new MoveError(`Choose a new number (or remove) for ${r.label || r.display_phone || r.phone_number_id}.`);
  }
  if (!byId.get(main.id)) throw new MoveError('Your main number must move to a number in the new WhatsApp Business Account.');
  for (const id of byId.keys()) {
    if (!rows.some((r) => r.id === id)) throw new MoveError('A number in the request does not belong to this workspace.');
  }

  let wabaNumbers: { id: string; display_phone_number?: string }[];
  try {
    wabaNumbers = await listWabaPhoneNumbers({ wabaId: input.waba_id, accessToken: input.access_token });
  } catch (err) {
    throw new MoveError(explainMetaError(err, 'waba_phone_numbers', { wabaId: input.waba_id }).summary);
  }
  const display = new Map(wabaNumbers.map((n) => [String(n.id), n.display_phone_number ?? null]));

  const chosen = [...byId.values()].filter((v): v is string => Boolean(v));
  for (const phoneId of chosen) {
    if (!display.has(phoneId)) {
      throw new MoveError(`Phone number ID ${phoneId} is not in the new WhatsApp Business Account. Add it there in WhatsApp Manager first.`);
    }
  }
  if (chosen.length > 0) {
    const { data: taken } = await db
      .from('whatsapp_config')
      .select('phone_number_id')
      .in('phone_number_id', chosen)
      .neq('account_id', accountId);
    if (taken && taken.length > 0) {
      throw new MoveError(`Number ${(taken[0] as { phone_number_id: string }).phone_number_id} is connected to another workspace.`, 409);
    }
  }

  const { data: tpl } = await db
    .from('message_templates')
    .select('id, name, language, status, meta_template_id')
    .eq('account_id', accountId);
  const candidates = ((tpl ?? []) as Pick<TemplateRow, 'id' | 'name' | 'language' | 'status' | 'meta_template_id'>[]).filter(
    shouldCopyTemplate,
  );
  let existing: { name: string; language: string }[] = [];
  try {
    existing = await listWabaTemplates({ wabaId: input.waba_id, accessToken: input.access_token });
  } catch (err) {
    throw new MoveError(explainMetaError(err, 'waba_phone_numbers', { wabaId: input.waba_id }).summary);
  }
  const there = new Set(existing.map((e) => `${e.name}|${e.language}`));

  const { count: forms } = await db
    .from('whatsapp_forms')
    .select('id', { count: 'exact', head: true })
    .eq('account_id', accountId)
    .not('meta_flow_id', 'is', null);
  const { data: ads } = await db.from('ad_conversion_settings').select('enabled').eq('account_id', accountId).maybeSingle();

  return {
    oldWabaId: main.waba_id,
    numbers: rows
      .sort((a, b) => Number(b.is_default) - Number(a.is_default))
      .map((r) => {
        const next = byId.get(r.id) ?? null;
        return {
          config_id: r.id,
          label: r.label,
          old_phone: r.display_phone || r.phone_number_id,
          is_default: r.is_default,
          remove: next === null,
          new_phone_number_id: next,
          new_display_phone: next ? display.get(next) ?? null : null,
        };
      }),
    templatesToCopy: candidates
      .filter((t) => !there.has(`${t.name}|${t.language}`))
      .map(({ id, name, language }) => ({ id, name, language })),
    templatesAlreadyThere: candidates
      .filter((t) => there.has(`${t.name}|${t.language}`))
      .map(({ id, name, language }) => ({ id, name, language })),
    formsToRepublish: forms ?? 0,
    adsToReconnect: Boolean((ads as { enabled?: boolean } | null)?.enabled),
  };
}

export interface TemplateCopyResult {
  id: string;
  name: string;
  language: string;
  meta_template_id: string | null;
  status: string;
  error: string | null;
}

export interface MoveResult {
  moveId: string;
  templates: TemplateCopyResult[];
  numbers: { config_id: string; phone_number_id: string | null; registration_error: string | null }[];
}

export async function runMove(
  db: SupabaseClient,
  accountId: string,
  actorId: string | null,
  input: MoveInput,
): Promise<MoveResult> {
  const check = await checkMove(db, accountId, input);
  const token = input.access_token;
  const ctx = { wabaId: input.waba_id };

  try {
    await subscribeWabaToApp({ wabaId: input.waba_id, accessToken: token });
  } catch (err) {
    throw new MoveError(explainMetaError(err, 'subscribe_waba', ctx).summary, 502);
  }

  // Register each new number (best effort, like the normal connect flow).
  const now = new Date().toISOString();
  const numbers = await Promise.all(
    check.numbers.map(async (n) => {
      if (n.remove || !n.new_phone_number_id) {
        return { config_id: n.config_id, phone_number_id: null, display_phone: null, registered_at: null, registration_error: null };
      }
      let registeredAt: string | null = null;
      let registrationError: string | null = null;
      if (input.pin) {
        try {
          await registerPhoneNumber({ phoneNumberId: n.new_phone_number_id, accessToken: token, pin: input.pin });
          registeredAt = now;
        } catch (err) {
          registrationError = explainMetaError(err, 'register', { ...ctx, phoneNumberId: n.new_phone_number_id }).summary;
        }
      }
      return {
        config_id: n.config_id,
        phone_number_id: n.new_phone_number_id,
        display_phone: n.new_display_phone,
        registered_at: registeredAt,
        registration_error: registrationError,
      };
    }),
  );

  // Copy templates (one at a time: Meta rate-limits template creation).
  const templates: TemplateCopyResult[] = [];
  const existingByKey = new Map<string, { id: string; status: string }>();
  if (check.templatesAlreadyThere.length > 0) {
    const listed = await listWabaTemplates({ wabaId: input.waba_id, accessToken: token }).catch(() => []);
    for (const e of listed) existingByKey.set(`${e.name}|${e.language}`, { id: e.id, status: e.status });
  }
  for (const t of check.templatesAlreadyThere) {
    const e = existingByKey.get(`${t.name}|${t.language}`);
    templates.push({ ...t, meta_template_id: e?.id ?? null, status: e ? normalizeStatus(e.status) : 'PENDING', error: null });
  }
  if (check.templatesToCopy.length > 0) {
    const { data: full } = await db
      .from('message_templates')
      .select(
        'id, name, language, category, status, meta_template_id, header_type, header_content, header_media_url, header_handle, body_text, footer_text, buttons, link_destinations, sample_values, carousel_cards',
      )
      .eq('account_id', accountId)
      .in('id', check.templatesToCopy.map((t) => t.id));
    const dryRun = isTemplatesDryRun();
    for (const row of (full ?? []) as TemplateRow[]) {
      const base = { id: row.id, name: row.name, language: row.language };
      try {
        if (dryRun) {
          templates.push({ ...base, meta_template_id: `dry-run-${crypto.randomUUID()}`, status: 'PENDING', error: null });
          continue;
        }
        const payload = payloadFromRow(row);
        await ensureMediaHeaderHandle(payload, token, accountId);
        const meta = await submitMessageTemplate({ wabaId: input.waba_id, accessToken: token, payload: buildMetaTemplatePayload(payload) });
        templates.push({ ...base, meta_template_id: meta.id, status: normalizeStatus(meta.status), error: null });
      } catch (err) {
        templates.push({
          ...base,
          meta_template_id: null,
          status: 'DRAFT',
          error: explainTemplateError(err, { name: row.name, language: row.language }),
        });
      }
    }
  }

  const { data: moveId, error } = await db.rpc('move_whatsapp_account', {
    p_account: accountId,
    p_actor: actorId,
    p_new_waba: input.waba_id,
    p_token: encrypt(token),
    p_numbers: numbers,
    p_templates: templates.map((t) => ({ id: t.id, meta_template_id: t.meta_template_id, status: t.status, error: t.error })),
  });
  if (error || !moveId) {
    console.error('[waba-move] switch failed:', error?.message);
    throw new MoveError(error?.message ? `The switch failed: ${error.message}` : 'The switch failed.', 500);
  }
  return {
    moveId: moveId as string,
    templates,
    numbers: numbers.map((n) => ({ config_id: n.config_id, phone_number_id: n.phone_number_id, registration_error: n.registration_error })),
  };
}

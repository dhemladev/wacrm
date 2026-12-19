// ============================================================
// Telesure R7: WhatsApp links, QR codes and the website widget.
//
// A link's address is /w/<code> on the short-link domain (or the main
// site). It counts the click and sends the person to wa.me with the
// pre-filled message plus "(ref <code>)". When that first message
// arrives, the webhook calls attributeSource() to record which link or
// widget started the chat.
// ============================================================

import { randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

export const WA_CODE_RE = /^[a-z0-9]{6}$/;
const ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

export function generateWaCode(random: (n: number) => Uint8Array = randomBytes): string {
  const bytes = random(6);
  let out = '';
  for (let i = 0; i < 6; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

export interface WidgetSettings {
  color: string;
  position: 'right' | 'left';
  button_text: string;
  greeting: string;
  agent_name: string;
  avatar_url: string | null;
  delay_seconds: number;
  show_on: string[];
  hide_on: string[];
  mobile: boolean;
  desktop: boolean;
}

export const DEFAULT_WIDGET: WidgetSettings = {
  color: '#25D366',
  position: 'right',
  button_text: 'Chat with us',
  greeting: 'Hi! How can we help you?',
  agent_name: '',
  avatar_url: null,
  delay_seconds: 0,
  show_on: [],
  hide_on: [],
  mobile: true,
  desktop: true,
};

export interface LinkInput {
  kind: 'link' | 'widget';
  name: string;
  whatsapp_config_id: string | null;
  prefill_text: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  tag_id: string | null;
  enabled: boolean;
  widget: WidgetSettings | Record<string, never>;
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const list = (v: unknown) =>
  Array.isArray(v)
    ? v
        .map((x) => (typeof x === 'string' ? x.trim().slice(0, 200) : ''))
        .filter(Boolean)
        .slice(0, 10)
    : [];

export function parseWidget(raw: unknown): Result<WidgetSettings> {
  const w = (raw ?? {}) as Record<string, unknown>;
  const color = typeof w.color === 'string' && /^#[0-9a-f]{6}$/i.test(w.color) ? w.color : DEFAULT_WIDGET.color;
  const avatar = str(w.avatar_url, 500);
  if (avatar && !/^https:\/\//i.test(avatar)) return { ok: false, error: 'The photo address must start with https://' };
  const delay = Number(w.delay_seconds ?? 0);
  if (!Number.isInteger(delay) || delay < 0 || delay > 120) return { ok: false, error: 'Show after 0 to 120 seconds.' };
  const mobile = w.mobile !== false;
  const desktop = w.desktop !== false;
  if (!mobile && !desktop) return { ok: false, error: 'Show the button on phones, computers or both.' };
  return {
    ok: true,
    value: {
      color,
      position: w.position === 'left' ? 'left' : 'right',
      button_text: str(w.button_text, 30) ?? DEFAULT_WIDGET.button_text,
      greeting: str(w.greeting, 200) ?? '',
      agent_name: str(w.agent_name, 50) ?? '',
      avatar_url: avatar,
      delay_seconds: delay,
      show_on: list(w.show_on),
      hide_on: list(w.hide_on),
      mobile,
      desktop,
    },
  };
}

export function parseLinkInput(raw: unknown): Result<LinkInput> {
  const b = (raw ?? {}) as Record<string, unknown>;
  const kind = b.kind === 'widget' ? 'widget' : 'link';
  const name = str(b.name, 80);
  if (!name) return { ok: false, error: 'Give it a name.' };
  let widget: WidgetSettings | Record<string, never> = {};
  if (kind === 'widget') {
    const w = parseWidget(b.widget);
    if (!w.ok) return w;
    widget = w.value;
  }
  const optUuid = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : null);
  return {
    ok: true,
    value: {
      kind,
      name,
      whatsapp_config_id: optUuid(b.whatsapp_config_id),
      prefill_text: str(b.prefill_text, 500),
      utm_source: str(b.utm_source, 100),
      utm_medium: str(b.utm_medium, 100),
      utm_campaign: str(b.utm_campaign, 100),
      tag_id: optUuid(b.tag_id),
      enabled: b.enabled !== false,
      widget,
    },
  };
}

/** The pre-filled message with the reference that tells us where the chat came from. */
export function prefillWithRef(text: string | null, code: string): string {
  const body = (text ?? '').trim() || 'Hi!';
  return `${body} (ref ${code})`;
}

const REF_RE = /\(\s*ref[:\s]+([a-z0-9]{6})\s*\)/i;

export function extractRefCode(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = REF_RE.exec(text);
  return m ? m[1].toLowerCase() : null;
}

export function waMeUrl(phone: string, text: string): string {
  const digits = phone.replace(/\D/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

export function deviceOf(userAgent: string | null | undefined): 'mobile' | 'tablet' | 'desktop' {
  const ua = userAgent ?? '';
  if (/ipad|tablet|kindle|silk/i.test(ua) || (/android/i.test(ua) && !/mobile/i.test(ua))) return 'tablet';
  if (/mobi|iphone|ipod|android|blackberry|opera mini|iemobile/i.test(ua)) return 'mobile';
  return 'desktop';
}

/** Public address of a link: the short-link domain when set, else the app. */
export function linkAddress(code: string, origin: string): string {
  const base = (process.env.NEXT_PUBLIC_SHORT_LINK_BASE_URL || origin).replace(/\/+$/, '');
  return `${base}/w/${code}`;
}

/**
 * Record which link or widget started a chat, from "(ref <code>)" in an
 * inbound message. First source wins on both the chat and the contact.
 * Never throws (attribution must not break message handling).
 */
export async function attributeSource(
  db: SupabaseClient,
  // newContact: the contact was created by this message. Only then is the
  // link its "first source" (an existing customer scanning a QR is not new).
  args: { accountId: string; contactId: string; conversationId: string; text: string | null | undefined; newContact?: boolean },
): Promise<string | null> {
  const code = extractRefCode(args.text);
  if (!code) return null;
  try {
    const { data: link } = await db.from('wa_links').select('id, tag_id').eq('code', code).eq('account_id', args.accountId).maybeSingle();
    if (!link) return null;
    const l = link as { id: string; tag_id: string | null };
    await Promise.all([
      db.from('conversations').update({ source_link_id: l.id }).eq('id', args.conversationId).eq('account_id', args.accountId).is('source_link_id', null),
      args.newContact
        ? db.from('contacts').update({ first_source_link_id: l.id }).eq('id', args.contactId).eq('account_id', args.accountId).is('first_source_link_id', null)
        : Promise.resolve(null),
      l.tag_id ? db.from('contact_tags').upsert({ contact_id: args.contactId, tag_id: l.tag_id }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true }) : Promise.resolve(null),
    ]);
    return l.id;
  } catch (err) {
    console.warn('[growth] attribution failed', err instanceof Error ? err.message : err);
    return null;
  }
}

/** What the widget script needs; nothing private. */
export function publicWidgetConfig(link: { code: string; prefill_text: string | null; widget: unknown }, origin: string) {
  const w = parseWidget(link.widget);
  const s = w.ok ? w.value : DEFAULT_WIDGET;
  return {
    href: linkAddress(link.code, origin),
    color: s.color,
    position: s.position,
    buttonText: s.button_text,
    greeting: s.greeting,
    agentName: s.agent_name,
    avatarUrl: s.avatar_url,
    delaySeconds: s.delay_seconds,
    showOn: s.show_on,
    hideOn: s.hide_on,
    mobile: s.mobile,
    desktop: s.desktop,
  };
}

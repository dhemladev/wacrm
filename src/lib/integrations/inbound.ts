// ============================================================
// Incoming lead webhooks (Telesure R4 M3).
//
// Zapier, Pabbly, Make, Google Sheets (Apps Script) or a CRM POST a
// contact to /api/inbound/<token>. WACRM creates or updates the
// contact, adds tags and custom fields, and fires the
// "Webhook Received" automation trigger with the payload as
// {{vars.<key>}} — usually to send a welcome template.
// ============================================================

import { createHash, randomBytes } from 'node:crypto';

export const INBOUND_TOKEN_PREFIX = 'wlh_';

export function newInboundToken(): { token: string; hash: string; hint: string } {
  const token = `${INBOUND_TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
  return { token, hash: hashInboundToken(token), hint: token.slice(-4) };
}

export function hashInboundToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function looksLikeInboundToken(token: string): boolean {
  return /^wlh_[A-Za-z0-9_-]{32}$/.test(token);
}

export interface InboundLead {
  phone: string;
  name: string | null;
  email: string | null;
  tags: string[];
  /** Custom field name → value. */
  fields: Record<string, string>;
  /** Every simple top-level value, for {{vars.<key>}}. */
  vars: Record<string, string>;
}

const PHONE_KEYS = ['phone', 'phone_number', 'mobile', 'whatsapp', 'contact_number', 'number'];
const NAME_KEYS = ['name', 'full_name', 'fullname', 'customer_name'];
const EMAIL_KEYS = ['email', 'email_address'];

function str(v: unknown, max = 500): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

function pick(obj: Record<string, unknown>, keys: string[]): string | null {
  const lower = new Map(Object.entries(obj).map(([k, v]) => [k.toLowerCase().replace(/[\s-]+/g, '_'), v]));
  for (const k of keys) {
    const v = str(lower.get(k));
    if (v) return v;
  }
  return null;
}

/** Var keys usable as {{vars.x}}: lowercase letters, digits, underscore. */
export function varKey(key: string): string {
  return key
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

/**
 * Read a JSON or form body into a lead. `first_name` + `last_name`
 * become the name; Zapier/Pabbly field names with spaces work.
 */
export function parseInboundLead(body: unknown): { ok: true; lead: InboundLead } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Send a JSON object (or form fields) with at least a phone number.' };
  }
  const obj = body as Record<string, unknown>;
  const phone = pick(obj, PHONE_KEYS);
  if (!phone || phone.replace(/\D/g, '').length < 8) {
    return { ok: false, error: 'A phone number is required (field "phone"), with country code, e.g. +919876543210.' };
  }
  const first = pick(obj, ['first_name', 'firstname']);
  const last = pick(obj, ['last_name', 'lastname']);
  const name = pick(obj, NAME_KEYS) ?? ([first, last].filter(Boolean).join(' ') || null);
  const emailRaw = pick(obj, EMAIL_KEYS);
  const email = emailRaw && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw.slice(0, 320) : null;

  const rawTags = obj.tags;
  const tags = (Array.isArray(rawTags) ? rawTags : typeof rawTags === 'string' ? rawTags.split(',') : [])
    .map((t) => str(t, 50))
    .filter((t): t is string => Boolean(t))
    .slice(0, 10);

  const fields: Record<string, string> = {};
  if (obj.fields && typeof obj.fields === 'object' && !Array.isArray(obj.fields)) {
    for (const [k, v] of Object.entries(obj.fields as Record<string, unknown>).slice(0, 50)) {
      const value = str(v, 2000);
      if (value) fields[k.trim().slice(0, 100)] = value;
    }
  }

  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj).slice(0, 100)) {
    const key = varKey(k);
    const value = str(v, 1000) ?? (typeof v === 'boolean' ? String(v) : null);
    if (key && value !== null && !(key in vars)) vars[key] = value;
  }
  for (const [k, v] of Object.entries(fields)) {
    const key = varKey(k);
    if (key && !(key in vars)) vars[key] = v;
  }
  vars.phone = phone;
  if (name) vars.name = name;
  if (email) vars.email = email;

  return { ok: true, lead: { phone, name, email, tags, fields, vars } };
}

/** Read a request body that may be JSON or form-encoded. */
export async function readInboundBody(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type') ?? '';
  const text = (await request.text()).slice(0, 64 * 1024);
  if (type.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

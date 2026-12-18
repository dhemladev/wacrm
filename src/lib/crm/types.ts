// ============================================================
// CRM sync (Telesure R4 M4): shared shapes, pure helpers.
// ============================================================

export type CrmProvider = 'hubspot' | 'zoho' | 'leadsquared';
export const CRM_PROVIDERS: CrmProvider[] = ['hubspot', 'zoho', 'leadsquared'];

export interface CrmContact {
  /** Digits with country code, no plus: 919876543210. */
  phone: string;
  name: string | null;
  email: string | null;
  tags: string[];
  /** e.g. "WhatsApp ad: Diwali sale". */
  source: string | null;
}

export interface CrmClient {
  /** Create or update the person; returns the CRM record id. */
  upsertContact(contact: CrmContact, knownId: string | null): Promise<string>;
  addNote(externalId: string, title: string, text: string): Promise<void>;
}

/** A refused CRM call, with a message safe to show the client. */
export class CrmError extends Error {
  constructor(
    message: string,
    /** Keys are wrong or revoked: stop and show the error. */
    readonly fatal = false,
  ) {
    super(message);
  }
}

export function splitName(name: string | null, fallback: string): { first: string; last: string } {
  const clean = (name ?? '').trim().replace(/\s+/g, ' ');
  if (!clean || /^[+\d\s()-]+$/.test(clean)) return { first: '', last: fallback };
  const i = clean.lastIndexOf(' ');
  return i === -1 ? { first: '', last: clean } : { first: clean.slice(0, i), last: clean.slice(i + 1) };
}

export function e164(phone: string): string {
  return `+${phone.replace(/\D/g, '')}`;
}

/** The first note when WACRM creates or links a record. */
export function introNote(c: CrmContact): string {
  return [
    'Synced from Telesure WACRM (WhatsApp).',
    c.source ? `Source: ${c.source}` : null,
    c.tags.length ? `Tags: ${c.tags.join(', ')}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

/** Read a JSON error body into one readable line. */
export async function readError(res: Response): Promise<string> {
  const text = (await res.text().catch(() => '')).slice(0, 2000);
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const pick = (o: unknown): string | null => {
      if (!o || typeof o !== 'object') return null;
      const r = o as Record<string, unknown>;
      for (const k of ['message', 'Message', 'error_description', 'ExceptionMessage', 'error', 'code']) {
        if (typeof r[k] === 'string' && r[k]) return r[k] as string;
      }
      if (Array.isArray(r.data)) return pick(r.data[0]);
      return null;
    };
    return pick(j) ?? `HTTP ${res.status}`;
  } catch {
    return text.trim().slice(0, 300) || `HTTP ${res.status}`;
  }
}

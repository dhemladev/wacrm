// HubSpot CRM (Telesure R4 M4). Auth: an account "Service key" (pat-…),
// Bearer token. Phone is not an upsert key in HubSpot, so we search by
// phone (then email) and create or update. Notes use association 202.
import { CrmError, readError, splitName, e164, type CrmClient, type CrmContact } from './types';

const API = 'https://api.hubapi.com';

export function isHubspotKey(key: string): boolean {
  return /^pat-[a-z0-9]{2,4}-[A-Za-z0-9-]{20,}$/.test(key.trim());
}

async function call(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 401) throw new CrmError('HubSpot refused the service key. Create a new key and reconnect.', true);
  if (res.status === 403) {
    throw new CrmError('The HubSpot service key is missing a scope: add crm.objects.contacts.read and crm.objects.contacts.write.', true);
  }
  return res;
}

export async function verifyHubspot(token: string): Promise<string> {
  const res = await call(token, '/crm/v3/objects/contacts?limit=1');
  if (!res.ok) throw new CrmError(`HubSpot: ${await readError(res)}`);
  const info = await call(token, '/account-info/v3/details').catch(() => null);
  const body = info?.ok ? ((await info.json().catch(() => ({}))) as { portalId?: number; companyName?: string }) : {};
  return body.companyName || (body.portalId ? `HubSpot ${body.portalId}` : 'HubSpot');
}

export function hubspotProperties(c: CrmContact): Record<string, string> {
  const { first, last } = splitName(c.name, e164(c.phone));
  const props: Record<string, string> = { phone: e164(c.phone), lastname: last };
  if (first) props.firstname = first;
  if (c.email) props.email = c.email;
  return props;
}

async function search(token: string, property: string, value: string): Promise<string | null> {
  const res = await call(token, '/crm/v3/objects/contacts/search', {
    method: 'POST',
    body: JSON.stringify({ filterGroups: [{ filters: [{ propertyName: property, operator: 'EQ', value }] }], limit: 1 }),
  });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => ({}))) as { results?: { id: string }[] };
  return body.results?.[0]?.id ?? null;
}

export function hubspotClient(token: string): CrmClient {
  return {
    async upsertContact(c, knownId) {
      const properties = hubspotProperties(c);
      const id =
        knownId ?? (await search(token, 'phone', properties.phone)) ?? (c.email ? await search(token, 'email', c.email) : null);
      if (id) {
        const res = await call(token, `/crm/v3/objects/contacts/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ properties }),
        });
        if (res.ok) return id;
        if (res.status !== 404) throw new CrmError(`HubSpot: ${await readError(res)}`);
      }
      const res = await call(token, '/crm/v3/objects/contacts', { method: 'POST', body: JSON.stringify({ properties }) });
      if (res.status === 409 && c.email) {
        const existing = await search(token, 'email', c.email);
        if (existing) return existing;
      }
      if (!res.ok) throw new CrmError(`HubSpot: ${await readError(res)}`);
      return String(((await res.json()) as { id: string }).id);
    },
    async addNote(externalId, title, text) {
      const res = await call(token, '/crm/v3/objects/notes', {
        method: 'POST',
        body: JSON.stringify({
          properties: { hs_timestamp: new Date().toISOString(), hs_note_body: `<b>${escapeHtml(title)}</b><br>${escapeHtml(text).replace(/\n/g, '<br>')}` },
          associations: [
            { to: { id: externalId }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 202 }] },
          ],
        }),
      });
      if (!res.ok) throw new CrmError(`HubSpot note: ${await readError(res)}`);
    },
  };
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

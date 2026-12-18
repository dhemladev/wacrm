// Zoho CRM (Telesure R4 M4). The client makes a "Self Client" in the
// Zoho API Console of their data centre, generates a grant code with
// our scopes, and pastes client id + secret + code. We swap the code
// for a refresh token (kept encrypted) and refresh 1-hour access tokens.
import { CrmError, readError, splitName, e164, type CrmClient, type CrmContact } from './types';

export const ZOHO_DCS = {
  in: { accounts: 'https://accounts.zoho.in', api: 'https://www.zohoapis.in', console: 'https://api-console.zoho.in' },
  com: { accounts: 'https://accounts.zoho.com', api: 'https://www.zohoapis.com', console: 'https://api-console.zoho.com' },
  eu: { accounts: 'https://accounts.zoho.eu', api: 'https://www.zohoapis.eu', console: 'https://api-console.zoho.eu' },
  au: { accounts: 'https://accounts.zoho.com.au', api: 'https://www.zohoapis.com.au', console: 'https://api-console.zoho.com.au' },
} as const;
export type ZohoDc = keyof typeof ZOHO_DCS;
export const ZOHO_SCOPES = 'ZohoCRM.modules.leads.ALL,ZohoCRM.modules.contacts.ALL,ZohoCRM.modules.notes.ALL';
export const ZOHO_VERSION = 'v8';

export interface ZohoCredentials {
  dc: ZohoDc;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** From the token response; falls back to the data centre's API host. */
  apiDomain: string;
}

/** Only Zoho's own hosts (the token response names one). */
export function safeZohoApiDomain(domain: unknown, dc: ZohoDc): string {
  if (typeof domain === 'string' && /^https:\/\/www\.zohoapis\.(in|com|eu|com\.au|jp|ca|sa)$/.test(domain)) return domain;
  return ZOHO_DCS[dc].api;
}

async function tokenCall(dc: ZohoDc, params: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetch(`${ZOHO_DCS[dc].accounts}/oauth/v2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || body.error) {
    const err = String(body.error ?? `HTTP ${res.status}`);
    if (err === 'invalid_code') {
      throw new CrmError('Zoho says the grant code is invalid or expired (codes last a few minutes). Generate a new one and paste it right away.', true);
    }
    if (err === 'invalid_client') {
      throw new CrmError('Zoho did not recognise the Client ID / Secret. Check them, and that you picked the right data centre.', true);
    }
    throw new CrmError(`Zoho: ${err}`, err === 'invalid_token' || err === 'access_denied');
  }
  return body;
}

/** Grant code → refresh token (once, when connecting). */
export async function exchangeZohoCode(
  dc: ZohoDc,
  clientId: string,
  clientSecret: string,
  code: string,
): Promise<{ credentials: ZohoCredentials; accessToken: string; expiresAt: Date }> {
  const body = await tokenCall(dc, { grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret, code });
  if (typeof body.refresh_token !== 'string' || typeof body.access_token !== 'string') {
    throw new CrmError('Zoho did not return a refresh token. Generate the grant code again with the scopes shown.', true);
  }
  return {
    credentials: { dc, clientId, clientSecret, refreshToken: body.refresh_token, apiDomain: safeZohoApiDomain(body.api_domain, dc) },
    accessToken: body.access_token,
    expiresAt: new Date(Date.now() + (Number(body.expires_in) || 3600) * 1000),
  };
}

export async function refreshZohoToken(c: ZohoCredentials): Promise<{ accessToken: string; expiresAt: Date }> {
  const body = await tokenCall(c.dc, {
    grant_type: 'refresh_token',
    refresh_token: c.refreshToken,
    client_id: c.clientId,
    client_secret: c.clientSecret,
  });
  if (typeof body.access_token !== 'string') throw new CrmError('Zoho did not return an access token.', true);
  return { accessToken: body.access_token, expiresAt: new Date(Date.now() + (Number(body.expires_in) || 3600) * 1000) };
}

export function zohoRecord(c: CrmContact): Record<string, string> {
  const { first, last } = splitName(c.name, e164(c.phone));
  const rec: Record<string, string> = { Last_Name: last.slice(0, 80), Phone: e164(c.phone) };
  if (first) rec.First_Name = first.slice(0, 40);
  if (c.email) rec.Email = c.email;
  return rec;
}

export function zohoClient(apiDomain: string, accessToken: string, module: 'Leads' | 'Contacts'): CrmClient {
  const base = `${apiDomain}/crm/${ZOHO_VERSION}`;
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers: { Authorization: `Zoho-oauthtoken ${accessToken}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401) throw new CrmError('Zoho refused the access token. Reconnect Zoho CRM.', true);
    return res;
  };
  const firstId = async (res: Response): Promise<string | null> => {
    if (res.status === 204 || !res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { data?: { id?: string; details?: { id?: string } }[] };
    const d = body.data?.[0];
    return d?.id ?? d?.details?.id ?? null;
  };
  return {
    async upsertContact(c, knownId) {
      const record = zohoRecord(c);
      const id = knownId ?? (await firstId(await call(`/${module}/search?phone=${encodeURIComponent(record.Phone)}`)));
      if (id) {
        const res = await call(`/${module}`, { method: 'PUT', body: JSON.stringify({ data: [{ id, ...record }] }) });
        if (res.ok) return id;
        if (res.status !== 404) throw new CrmError(`Zoho: ${await readError(res)}`);
      }
      const res = await call(`/${module}`, { method: 'POST', body: JSON.stringify({ data: [record] }) });
      const created = res.ok ? await firstId(res) : null;
      if (!created) throw new CrmError(`Zoho: ${res.ok ? 'no record id returned' : await readError(res)}`);
      return created;
    },
    async addNote(externalId, title, text) {
      const note = { Note_Title: title.slice(0, 120), Note_Content: text.slice(0, 30000) };
      let res = await call('/Notes', {
        method: 'POST',
        body: JSON.stringify({ data: [{ ...note, Parent_Id: { module: { api_name: module }, id: externalId } }] }),
      });
      if (res.status === 400) {
        // Older payload shape.
        res = await call('/Notes', {
          method: 'POST',
          body: JSON.stringify({ data: [{ ...note, Parent_Id: externalId, se_module: module }] }),
        });
      }
      if (!res.ok) throw new CrmError(`Zoho note: ${await readError(res)}`);
    },
  };
}

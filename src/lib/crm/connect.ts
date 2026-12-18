// Check pasted CRM keys and turn them into stored credentials (R4 M4).
import { verifyHubspot, isHubspotKey } from './hubspot';
import { leadsquaredClient, normaliseLsqHost } from './leadsquared';
import { CrmError, type CrmProvider } from './types';
import { exchangeZohoCode, ZOHO_DCS, type ZohoDc } from './zoho';

export interface VerifiedConnection {
  displayName: string;
  credentials: Record<string, string>;
  settings: Record<string, unknown>;
  accessToken?: { token: string; expiresAt: Date };
}

const s = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export async function verifyConnection(provider: CrmProvider, body: Record<string, unknown>): Promise<VerifiedConnection> {
  if (provider === 'hubspot') {
    const token = s(body.token);
    if (!isHubspotKey(token)) throw new CrmError('Paste the HubSpot service key (it starts with "pat-").');
    return { displayName: await verifyHubspot(token), credentials: { token }, settings: {} };
  }
  if (provider === 'leadsquared') {
    const host = normaliseLsqHost(s(body.host) || 'api-in21.leadsquared.com');
    const accessKey = s(body.accessKey, 200);
    const secretKey = s(body.secretKey, 200);
    if (!host) throw new CrmError('The API host must be a LeadSquared host, e.g. api-in21.leadsquared.com.');
    if (!accessKey || !secretKey) throw new CrmError('Paste both the Access Key and the Secret Key.');
    await leadsquaredClient(host, accessKey, secretKey).verify();
    return { displayName: `LeadSquared (${host})`, credentials: { host, accessKey, secretKey }, settings: {} };
  }
  const dc = (s(body.dc) || 'in') as ZohoDc;
  if (!(dc in ZOHO_DCS)) throw new CrmError('Pick your Zoho data centre.');
  const clientId = s(body.clientId, 200);
  const clientSecret = s(body.clientSecret, 200);
  const code = s(body.code, 300);
  if (!clientId || !clientSecret || !code) throw new CrmError('Paste the Client ID, Client Secret and grant code.');
  const r = await exchangeZohoCode(dc, clientId, clientSecret, code);
  return {
    displayName: `Zoho CRM (${dc.toUpperCase()})`,
    credentials: r.credentials as unknown as Record<string, string>,
    settings: { zoho_module: body.zoho_module === 'Contacts' ? 'Contacts' : 'Leads' },
    accessToken: { token: r.accessToken, expiresAt: r.expiresAt },
  };
}

// LeadSquared (Telesure R4 M4). Auth: Access Key + Secret Key headers;
// a host per region (Mumbai: api-in21.leadsquared.com). Leads are
// created or updated by phone; notes go on the lead.
import { CrmError, readError, splitName, type CrmClient, type CrmContact } from './types';

export const LSQ_HOSTS = ['api-in21.leadsquared.com', 'api-in22.leadsquared.com', 'api.leadsquared.com', 'api-us11.leadsquared.com', 'api-sg11.leadsquared.com', 'api-eu11.leadsquared.com'];

/** Only LeadSquared API hosts (the client may paste the full URL). */
export function normaliseLsqHost(input: string): string | null {
  const host = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
  return /^api(-[a-z]{2}\d{2})?\.leadsquared\.com$/.test(host) ? host : null;
}

/** LeadSquared's phone style: +91-9876543210 for India, +<digits> otherwise. */
export function lsqPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  return d.length === 12 && d.startsWith('91') ? `+91-${d.slice(2)}` : `+${d}`;
}

export function lsqAttributes(c: CrmContact): { Attribute: string; Value: string }[] {
  const { first, last } = splitName(c.name, lsqPhone(c.phone));
  const out = [
    { Attribute: 'Phone', Value: lsqPhone(c.phone) },
    { Attribute: 'LastName', Value: last },
  ];
  if (first) out.push({ Attribute: 'FirstName', Value: first });
  if (c.email) out.push({ Attribute: 'EmailAddress', Value: c.email });
  out.push({ Attribute: 'SearchBy', Value: 'Phone' });
  return out;
}

export function leadsquaredClient(host: string, accessKey: string, secretKey: string): CrmClient & { verify(): Promise<void> } {
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`https://${host}/v2/${path}`, {
      ...init,
      headers: { 'x-LSQ-AccessKey': accessKey, 'x-LSQ-SecretKey': secretKey, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) {
      throw new CrmError('LeadSquared refused the Access Key / Secret Key (or the host is for another region).', true);
    }
    return res;
  };
  return {
    async verify() {
      const res = await call('LeadManagement.svc/RetrieveLeadByPhoneNumber?phone=%2B91-0000000000');
      if (!res.ok) throw new CrmError(`LeadSquared: ${await readError(res)}`, true);
    },
    async upsertContact(c) {
      const res = await call('LeadManagement.svc/Lead.CreateOrUpdate?postUpdatedLead=false', {
        method: 'POST',
        body: JSON.stringify(lsqAttributes(c)),
      });
      const body = (await res.json().catch(() => ({}))) as { Status?: string; Message?: { Id?: string } | string };
      const id = typeof body.Message === 'object' ? body.Message?.Id : undefined;
      if (!res.ok || !id) {
        throw new CrmError(`LeadSquared: ${typeof body.Message === 'string' ? body.Message : `HTTP ${res.status}`}`);
      }
      return id;
    },
    async addNote(externalId, title, text) {
      const res = await call('LeadManagement.svc/CreateNote', {
        method: 'POST',
        body: JSON.stringify({ RelatedProspectId: externalId, Note: `${title}\n${text}`.slice(0, 4000) }),
      });
      if (!res.ok) throw new CrmError(`LeadSquared note: ${await readError(res)}`);
    },
  };
}

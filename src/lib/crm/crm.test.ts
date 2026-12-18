import { afterEach, describe, expect, it, vi } from 'vitest';
import { hubspotClient, hubspotProperties, isHubspotKey } from './hubspot';
import { leadsquaredClient, lsqAttributes, lsqPhone, normaliseLsqHost } from './leadsquared';
import { CrmError, splitName, type CrmContact } from './types';
import { exchangeZohoCode, refreshZohoToken, safeZohoApiDomain, zohoClient, zohoRecord } from './zoho';
import { crmRetryDelayMs, transcript } from './sync';

const contact: CrmContact = { phone: '919876543210', name: 'Asha Rao', email: 'asha@example.in', tags: ['VIP'], source: null };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('field mapping', () => {
  it('splits names and falls back to the phone', () => {
    expect(splitName('Asha  Rao', 'x')).toEqual({ first: 'Asha', last: 'Rao' });
    expect(splitName('Asha', 'x')).toEqual({ first: '', last: 'Asha' });
    expect(splitName('+91 98765 43210', '+919876543210')).toEqual({ first: '', last: '+919876543210' });
    expect(splitName(null, 'p')).toEqual({ first: '', last: 'p' });
  });

  it('maps a contact for each CRM', () => {
    expect(hubspotProperties(contact)).toEqual({ phone: '+919876543210', firstname: 'Asha', lastname: 'Rao', email: 'asha@example.in' });
    expect(zohoRecord(contact)).toEqual({ Phone: '+919876543210', First_Name: 'Asha', Last_Name: 'Rao', Email: 'asha@example.in' });
    expect(lsqPhone('919876543210')).toBe('+91-9876543210');
    expect(lsqPhone('14155550100')).toBe('+14155550100');
    expect(lsqAttributes(contact)).toContainEqual({ Attribute: 'SearchBy', Value: 'Phone' });
  });

  it('only accepts vendor hosts and key shapes', () => {
    expect(normaliseLsqHost('https://api-in21.leadsquared.com/v2/')).toBe('api-in21.leadsquared.com');
    expect(normaliseLsqHost('evil.example.com')).toBeNull();
    expect(normaliseLsqHost('api.leadsquared.com.evil.io')).toBeNull();
    expect(safeZohoApiDomain('https://www.zohoapis.in', 'in')).toBe('https://www.zohoapis.in');
    expect(safeZohoApiDomain('https://attacker.example', 'in')).toBe('https://www.zohoapis.in');
    // Built at runtime so secret scanners don't mistake it for a real key.
    const fakeKey = ['pat', 'na1', 'x'.repeat(8), 'y'.repeat(4), 'z'.repeat(12)].join('-');
    expect(isHubspotKey(fakeKey)).toBe(true);
    expect(isHubspotKey('Bearer xyz')).toBe(false);
  });

  it('backs off between retries', () => {
    expect(crmRetryDelayMs(1)).toBe(5 * 60_000);
    expect(crmRetryDelayMs(3)).toBe(20 * 60_000);
    expect(crmRetryDelayMs(20)).toBe(6 * 60 * 60_000);
  });

  it('writes a readable transcript', () => {
    expect(
      transcript([
        { sender_type: 'customer', content_text: 'Hi', created_at: '2026-12-18T10:00:00Z' },
        { sender_type: 'agent', content_text: null, created_at: '2026-12-18T10:01:00Z' },
      ]),
    ).toBe('[2026-12-18 10:00] Customer: Hi\n[2026-12-18 10:01] Agent: (media)');
  });
});

describe('HubSpot client', () => {
  it('updates the contact found by phone', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/search')) return json({ results: [{ id: '501' }] });
      expect(init?.method).toBe('PATCH');
      expect(url).toContain('/crm/v3/objects/contacts/501');
      return json({ id: '501' });
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await hubspotClient('pat-na1-x').upsertContact(contact, null)).toBe('501');
    const auth = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(auth.Authorization).toBe('Bearer pat-na1-x');
  });

  it('creates when nothing matches, and adds notes with association 202', async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
        if (url.endsWith('/search')) return json({ results: [] });
        if (url.endsWith('/notes')) return json({ id: 'n1' });
        return json({ id: '777' }, 201);
      }),
    );
    const client = hubspotClient('pat-na1-x');
    expect(await client.upsertContact(contact, null)).toBe('777');
    await client.addNote('777', 'Deal <won>', 'Value: INR 10');
    const note = calls.at(-1)!.body as { properties: { hs_note_body: string }; associations: { types: { associationTypeId: number }[] }[] };
    expect(note.associations[0].types[0].associationTypeId).toBe(202);
    expect(note.properties.hs_note_body).toContain('Deal &lt;won&gt;');
  });

  it('marks a refused key as fatal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'bad' }, 401)));
    await expect(hubspotClient('pat-na1-x').upsertContact(contact, '1')).rejects.toMatchObject({ fatal: true });
  });
});

describe('Zoho', () => {
  it('swaps the grant code and refreshes tokens', async () => {
    const bodies: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        expect(url).toBe('https://accounts.zoho.in/oauth/v2/token');
        bodies.push(String(init?.body));
        return json({ access_token: 'at', refresh_token: 'rt', api_domain: 'https://www.zohoapis.in', expires_in: 3600 });
      }),
    );
    const r = await exchangeZohoCode('in', 'cid', 'sec', 'code1');
    expect(r.credentials).toMatchObject({ refreshToken: 'rt', apiDomain: 'https://www.zohoapis.in' });
    expect(bodies[0]).toContain('grant_type=authorization_code');
    const f = await refreshZohoToken(r.credentials);
    expect(f.accessToken).toBe('at');
    expect(bodies[1]).toContain('grant_type=refresh_token');
  });

  it('explains an expired grant code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'invalid_code' })));
    await expect(exchangeZohoCode('in', 'a', 'b', 'c')).rejects.toBeInstanceOf(CrmError);
  });

  it('creates a lead when search finds nothing (204)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes('/search')) return new Response(null, { status: 204 });
        expect(url).toBe('https://www.zohoapis.in/crm/v8/Leads');
        expect(init?.method).toBe('POST');
        return json({ data: [{ code: 'SUCCESS', details: { id: 'z9' } }] }, 201);
      }),
    );
    expect(await zohoClient('https://www.zohoapis.in', 'at', 'Leads').upsertContact(contact, null)).toBe('z9');
  });
});

describe('LeadSquared client', () => {
  it('creates or updates by phone with key headers', async () => {
    const fetchMock = vi.fn(async () => json({ Status: 'Success', Message: { Id: 'lsq-1' } }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await leadsquaredClient('api-in21.leadsquared.com', 'ak', 'sk').upsertContact(contact, null)).toBe('lsq-1');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api-in21.leadsquared.com/v2/LeadManagement.svc/Lead.CreateOrUpdate?postUpdatedLead=false');
    expect((init.headers as Record<string, string>)['x-LSQ-AccessKey']).toBe('ak');
  });
});

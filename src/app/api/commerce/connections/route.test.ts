import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireRole = vi.fn();
const accountHasFeature = vi.fn();
const fetchShop = vi.fn();
const shopifyAdminToken = vi.fn();
const registerShopifyWebhooks = vi.fn();
const checkWooStore = vi.fn();
const registerWooWebhooks = vi.fn();
const inserts: { table: string; row: Record<string, unknown> }[] = [];
const deletes: string[] = [];
let existingConnection: { id: string; status: string } | null = null;

vi.mock('@/lib/auth/account', () => ({
  requireRole: (...a: unknown[]) => requireRole(...a),
  toErrorResponse: (err: unknown) => new Response(JSON.stringify({ error: String(err) }), { status: 500 }),
}));
vi.mock('@/lib/platform/features', () => ({ accountHasFeature: (...a: unknown[]) => accountHasFeature(...a) }));
vi.mock('@/lib/whatsapp/encryption', () => ({ encrypt: (s: string) => `enc(${s})` }));
vi.mock('@/lib/commerce/shopify', async (orig) => ({
  ...(await orig<typeof import('@/lib/commerce/shopify')>()),
  fetchShop: (...a: unknown[]) => fetchShop(...a),
  shopifyAdminToken: (...a: unknown[]) => shopifyAdminToken(...a),
  registerShopifyWebhooks: (...a: unknown[]) => registerShopifyWebhooks(...a),
}));
vi.mock('@/lib/commerce/woocommerce', async (orig) => ({
  ...(await orig<typeof import('@/lib/commerce/woocommerce')>()),
  checkWooStore: (...a: unknown[]) => checkWooStore(...a),
  registerWooWebhooks: (...a: unknown[]) => registerWooWebhooks(...a),
}));
vi.mock('@/lib/automations/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'update']) b[m] = () => b;
      b.maybeSingle = async () => ({ data: existingConnection, error: null });
      b.insert = (row: Record<string, unknown>) => {
        inserts.push({ table, row });
        const r: Record<string, unknown> = {
          select: () => r,
          single: async () => ({ data: { id: 'conn-1' }, error: null }),
          then: (res: (v: unknown) => unknown) => res({ error: null }),
        };
        return r;
      };
      b.delete = () => ({ eq: async (_c: string, id: string) => (deletes.push(id), { error: null }) });
      b.then = (res: (v: unknown) => unknown) => res({ error: null });
      return b;
    },
  }),
}));

import { POST } from './route';
import { __resetRateLimitForTests } from '@/lib/rate-limit';
import { ShopifyError } from '@/lib/commerce/shopify';

function connect(body: unknown) {
  return POST(new Request('http://x/api/commerce/connections', { method: 'POST', body: JSON.stringify(body) }));
}

const shopifyBody = { provider: 'shopify', shop: 'asha-silks', clientId: 'c'.repeat(32), clientSecret: 's'.repeat(32) };

beforeEach(() => {
  __resetRateLimitForTests();
  inserts.length = 0;
  deletes.length = 0;
  existingConnection = null;
  requireRole.mockResolvedValue({ accountId: 'acct', userId: 'user' });
  accountHasFeature.mockResolvedValue(true);
  shopifyAdminToken.mockResolvedValue('tok');
  fetchShop.mockResolvedValue({ name: 'Asha Silks', currency: 'INR' });
  registerShopifyWebhooks.mockResolvedValue(['gid://1']);
  checkWooStore.mockResolvedValue({ name: 'myshop.in' });
  registerWooWebhooks.mockResolvedValue(['12', '13']);
});

describe('POST /api/commerce/connections', () => {
  it('needs admin and the plan feature', async () => {
    accountHasFeature.mockResolvedValue(false);
    const res = await connect(shopifyBody);
    expect(requireRole).toHaveBeenCalledWith('admin');
    expect(res.status).toBe(403);
    expect(fetchShop).not.toHaveBeenCalled();
  });

  it('validates the input before calling the store', async () => {
    expect((await connect({ provider: 'magento' })).status).toBe(400);
    expect((await connect({ ...shopifyBody, shop: 'evil.com' })).status).toBe(400);
    expect((await connect({ ...shopifyBody, clientSecret: 'short' })).status).toBe(400);
    expect((await connect({ provider: 'woocommerce', storeUrl: 'http://myshop.in', consumerKey: 'ck_' + 'a'.repeat(30), consumerSecret: 'cs_' + 'b'.repeat(30) })).status).toBe(400);
    expect((await connect({ provider: 'woocommerce', storeUrl: 'https://myshop.in', consumerKey: 'nope', consumerSecret: 'nope' })).status).toBe(400);
    expect(shopifyAdminToken).not.toHaveBeenCalled();
    expect(checkWooStore).not.toHaveBeenCalled();
  });

  it('connects a Shopify Dev Dashboard app and stores only encrypted secrets', async () => {
    const res = await connect(shopifyBody);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: 'conn-1', display_name: 'Asha Silks' });
    expect(shopifyAdminToken).toHaveBeenCalledWith('asha-silks.myshopify.com', {
      mode: 'client_credentials',
      clientId: 'c'.repeat(32),
      clientSecret: 's'.repeat(32),
    });
    expect(registerShopifyWebhooks).toHaveBeenCalledWith(
      'asha-silks.myshopify.com',
      'tok',
      expect.stringMatching(/\/api\/commerce\/shopify\/conn-1$/),
    );
    const secret = inserts.find((i) => i.table === 'store_connection_secrets')!.row;
    expect(String(secret.access_token_enc)).toMatch(/^enc\(/);
    expect(secret.api_secret_enc).toBe(`enc(${'s'.repeat(32)})`);
    expect(inserts.find((i) => i.table === 'store_connections')!.row).toMatchObject({
      store_url: 'https://asha-silks.myshopify.com',
      provider: 'shopify',
    });
  });

  it('connects WooCommerce and gives the webhooks a generated secret', async () => {
    const res = await connect({
      provider: 'woocommerce',
      storeUrl: 'myshop.in',
      consumerKey: 'ck_' + 'a'.repeat(40),
      consumerSecret: 'cs_' + 'b'.repeat(40),
    });
    expect(res.status).toBe(200);
    const [url, , callback, secret] = registerWooWebhooks.mock.calls[0];
    expect(url).toBe('https://myshop.in');
    expect(callback).toMatch(/\/api\/commerce\/woocommerce\/conn-1$/);
    expect(String(secret)).toMatch(/^[a-f0-9]{64}$/);
  });

  it('refuses a store that is already connected', async () => {
    existingConnection = { id: 'old', status: 'active' };
    const res = await connect(shopifyBody);
    expect(res.status).toBe(409);
    expect(inserts).toHaveLength(0);
  });

  it('removes the half-made connection when webhooks fail, and shows the store error', async () => {
    registerShopifyWebhooks.mockRejectedValue(new ShopifyError('The app is missing a permission.'));
    const res = await connect(shopifyBody);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('missing a permission');
    expect(deletes).toContain('conn-1');
  });
});

import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadConnectionWithSecrets = vi.fn();
const firstDelivery = vi.fn();
const processOrder = vi.fn();
const processCheckout = vi.fn();
const processFulfillment = vi.fn();
const afterTasks: (() => Promise<void>)[] = [];

vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => Promise<void>) => afterTasks.push(fn),
}));
vi.mock('@/lib/commerce/process', () => ({
  loadConnectionWithSecrets: (...a: unknown[]) => loadConnectionWithSecrets(...a),
  firstDelivery: (...a: unknown[]) => firstDelivery(...a),
  processOrder: (...a: unknown[]) => processOrder(...a),
  processCheckout: (...a: unknown[]) => processCheckout(...a),
  processFulfillment: (...a: unknown[]) => processFulfillment(...a),
}));

import { POST as shopifyPOST } from './shopify/[connectionId]/route';
import { POST as wooPOST } from './woocommerce/[connectionId]/route';

const ID = '11111111-1111-1111-1111-111111111111';
const sign = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('base64');
const connection = { id: ID, account_id: 'acct', provider: 'shopify', display_name: 'Asha Silks' };

function shopify(body: string, headers: Record<string, string>) {
  return shopifyPOST(new Request(`http://x/api/commerce/shopify/${ID}`, { method: 'POST', body, headers }), {
    params: Promise.resolve({ connectionId: ID }),
  });
}
function woo(body: string, headers: Record<string, string>) {
  return wooPOST(new Request(`http://x/api/commerce/woocommerce/${ID}`, { method: 'POST', body, headers }), {
    params: Promise.resolve({ connectionId: ID }),
  });
}
async function runAfter() {
  while (afterTasks.length) await afterTasks.shift()!();
}

beforeEach(() => {
  afterTasks.length = 0;
  firstDelivery.mockResolvedValue(true);
  loadConnectionWithSecrets.mockResolvedValue({
    connection,
    secrets: { accessToken: '{}', apiSecret: 'app-secret', webhookSecret: 'wh-secret' },
  });
});

describe('Shopify webhook', () => {
  const order = JSON.stringify({ id: 5, name: '#1005', phone: '9876543210', total_price: '10' });

  it('rejects unknown connections and bad signatures without processing', async () => {
    loadConnectionWithSecrets.mockResolvedValueOnce(null);
    expect((await shopify(order, {})).status).toBe(404);
    const res = await shopify(order, { 'x-shopify-hmac-sha256': sign(order, 'wrong'), 'x-shopify-topic': 'orders/create' });
    expect(res.status).toBe(401);
    await runAfter();
    expect(processOrder).not.toHaveBeenCalled();
  });

  it('processes a signed order after answering', async () => {
    const res = await shopify(order, {
      'x-shopify-hmac-sha256': sign(order, 'app-secret'),
      'x-shopify-topic': 'orders/create',
      'x-shopify-webhook-id': 'wh-1',
    });
    expect(res.status).toBe(200);
    expect(firstDelivery).toHaveBeenCalledWith(ID, 'wh-1');
    expect(processOrder).not.toHaveBeenCalled();
    await runAfter();
    expect(processOrder).toHaveBeenCalledWith(connection, expect.objectContaining({ externalId: '5', number: '#1005' }));
  });

  it('skips a repeated delivery', async () => {
    firstDelivery.mockResolvedValueOnce(false);
    const res = await shopify(order, { 'x-shopify-hmac-sha256': sign(order, 'app-secret'), 'x-shopify-topic': 'orders/updated' });
    expect(await res.json()).toMatchObject({ duplicate: true });
    await runAfter();
    expect(processOrder).not.toHaveBeenCalled();
  });

  it('routes fulfilments and checkouts', async () => {
    const f = JSON.stringify({ order_id: 5, tracking_number: 'AWB', tracking_url: 'https://t' });
    await shopify(f, { 'x-shopify-hmac-sha256': sign(f, 'app-secret'), 'x-shopify-topic': 'fulfillments/create' });
    const c = JSON.stringify({ token: 'tok', phone: '9876543210', abandoned_checkout_url: 'https://r' });
    await shopify(c, { 'x-shopify-hmac-sha256': sign(c, 'app-secret'), 'x-shopify-topic': 'checkouts/update' });
    await runAfter();
    expect(processFulfillment).toHaveBeenCalledWith(connection, '5', { url: 'https://t', number: 'AWB', delivered: false });
    expect(processCheckout).toHaveBeenCalledWith(connection, expect.objectContaining({ token: 'tok', checkoutUrl: 'https://r' }));
  });
});

describe('WooCommerce webhook', () => {
  const order = JSON.stringify({ id: 9, number: '1009', status: 'processing', total: '5' });

  it('acknowledges the creation ping', async () => {
    expect((await woo('webhook_id=4', {})).status).toBe(200);
  });

  it('rejects a bad signature, processes a signed order, skips repeats', async () => {
    expect((await woo(order, { 'x-wc-webhook-signature': sign(order, 'nope'), 'x-wc-webhook-topic': 'order.created' })).status).toBe(401);
    const ok = await woo(order, {
      'x-wc-webhook-signature': sign(order, 'wh-secret'),
      'x-wc-webhook-topic': 'order.created',
      'x-wc-webhook-delivery-id': 'd1',
    });
    expect(ok.status).toBe(200);
    await runAfter();
    expect(processOrder).toHaveBeenCalledWith(connection, expect.objectContaining({ externalId: '9', placed: true }));

    processOrder.mockClear();
    firstDelivery.mockResolvedValueOnce(false);
    await woo(order, { 'x-wc-webhook-signature': sign(order, 'wh-secret'), 'x-wc-webhook-topic': 'order.updated' });
    await runAfter();
    expect(processOrder).not.toHaveBeenCalled();
  });

  it('ignores non-order topics', async () => {
    const body = JSON.stringify({ id: 1 });
    const res = await woo(body, { 'x-wc-webhook-signature': sign(body, 'wh-secret'), 'x-wc-webhook-topic': 'product.updated' });
    expect(await res.json()).toMatchObject({ ignored: true });
  });
});

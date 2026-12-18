import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  abandonedMinutes,
  eventsToFire,
  formatAmount,
  isAbandoned,
  itemsSummary,
  looksLikeCod,
  orderVars,
  toWhatsAppPhone,
  triggerForEvent,
  type NormalizedOrder,
} from './events';
import {
  mapShopifyCheckout,
  mapShopifyOrder,
  normaliseShopDomain,
  trackingOf,
  verifyShopifyHmac,
  webhookSecretOf,
} from './shopify';
import { isWooPing, mapWooOrder, normaliseStoreUrl, verifyWooSignature } from './woocommerce';

const sign = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('base64');

describe('toWhatsAppPhone', () => {
  it('adds 91 to Indian numbers and keeps country codes', () => {
    expect(toWhatsAppPhone('98765 43210')).toBe('919876543210');
    expect(toWhatsAppPhone('09876543210')).toBe('919876543210');
    expect(toWhatsAppPhone('+91 98765-43210')).toBe('919876543210');
    expect(toWhatsAppPhone('+1 (415) 555-0100')).toBe('14155550100');
    expect(toWhatsAppPhone('0044 20 7946 0958')).toBe('442079460958');
    expect(toWhatsAppPhone('12345')).toBeNull();
    expect(toWhatsAppPhone('')).toBeNull();
  });
});

describe('helpers', () => {
  it('summarises items and formats amounts', () => {
    expect(itemsSummary([{ name: 'Silk saree', quantity: 2 }, { name: 'Dupatta', quantity: 1 }])).toBe(
      'Silk saree ×2, Dupatta',
    );
    expect(itemsSummary([{ name: 'x'.repeat(70) }, { name: 'y'.repeat(70) }, { name: 'z' }])).toMatch(/\+2 more$/);
    expect(formatAmount(1499, 'INR')).toBe('₹1499');
    expect(formatAmount(12.5, 'USD')).toBe('12.50 USD');
  });

  it('spots cash on delivery', () => {
    expect(looksLikeCod('Cash on Delivery (COD)')).toBe(true);
    expect(looksLikeCod('cod')).toBe(true);
    expect(looksLikeCod('Razorpay')).toBe(false);
    expect(looksLikeCod('Codeword Pay')).toBe(false);
  });

  it('clamps the abandoned-cart delay', () => {
    expect(abandonedMinutes({})).toBe(60);
    expect(abandonedMinutes({ abandoned_cart_minutes: 5 })).toBe(15);
    expect(abandonedMinutes({ abandoned_cart_minutes: 10_000 })).toBe(72 * 60);
  });
});

const order = (over: Partial<NormalizedOrder> = {}): NormalizedOrder => ({
  externalId: '1',
  number: '#1001',
  phone: '919876543210',
  customerName: 'Asha Rao',
  currency: 'INR',
  total: 1499,
  paymentMethod: 'Razorpay',
  isCod: false,
  financialStatus: 'paid',
  fulfillmentStatus: null,
  placed: true,
  shipped: false,
  delivered: false,
  cancelled: false,
  trackingUrl: null,
  trackingNumber: null,
  statusUrl: null,
  items: 'Silk saree',
  checkoutToken: null,
  ...over,
});

describe('eventsToFire (each update once)', () => {
  it('confirms a new order once', () => {
    expect(eventsToFire(order(), {})).toEqual(['placed']);
    expect(eventsToFire(order(), { placed: 't' })).toEqual([]);
  });

  it('sends shipping once, and delivered replaces an unsent shipping message', () => {
    expect(eventsToFire(order({ shipped: true }), { placed: 't' })).toEqual(['shipped']);
    expect(eventsToFire(order({ shipped: true }), { placed: 't', shipped: 't' })).toEqual([]);
    expect(eventsToFire(order({ shipped: true, delivered: true }), { placed: 't' })).toEqual(['delivered']);
    expect(eventsToFire(order({ shipped: true, delivered: true }), { placed: 't', shipped: 't', delivered: 't' })).toEqual(
      [],
    );
  });

  it('a cancelled order only gets the cancellation', () => {
    expect(eventsToFire(order({ cancelled: true }), {})).toEqual(['cancelled']);
    expect(eventsToFire(order({ cancelled: true }), { placed: 't', cancelled: 't' })).toEqual([]);
  });

  it('an order created already fulfilled gets confirmation then shipping', () => {
    expect(eventsToFire(order({ shipped: true }), {})).toEqual(['placed', 'shipped']);
  });

  it('maps COD orders to their own trigger', () => {
    expect(triggerForEvent('placed', order({ isCod: true }))).toBe('cod_order_placed');
    expect(triggerForEvent('placed', order())).toBe('order_placed');
    expect(triggerForEvent('shipped', order())).toBe('order_shipped');
  });

  it('gives automations friendly values', () => {
    expect(orderVars(order(), 'Asha Silks')).toMatchObject({
      customer_name: 'Asha',
      order_number: '#1001',
      total: '₹1499',
      store_name: 'Asha Silks',
      tracking_url: '',
    });
    expect(orderVars(order({ customerName: null }), 'S').customer_name).toBe('there');
  });
});

describe('isAbandoned', () => {
  const now = new Date('2026-12-18T12:00:00Z');
  const at = (minsAgo: number) => new Date(now.getTime() - minsAgo * 60_000).toISOString();
  it('waits for the delay, skips finished or reminded checkouts, and gives up after a week', () => {
    expect(isAbandoned({ updated_at: at(59), completed_at: null, notified_at: null }, 60, now)).toBe(false);
    expect(isAbandoned({ updated_at: at(61), completed_at: null, notified_at: null }, 60, now)).toBe(true);
    expect(isAbandoned({ updated_at: at(61), completed_at: at(1), notified_at: null }, 60, now)).toBe(false);
    expect(isAbandoned({ updated_at: at(61), completed_at: null, notified_at: at(1) }, 60, now)).toBe(false);
    expect(isAbandoned({ updated_at: at(8 * 24 * 60), completed_at: null, notified_at: null }, 60, now)).toBe(false);
  });
});

describe('Shopify', () => {
  it('normalises store addresses', () => {
    expect(normaliseShopDomain('my-store')).toBe('my-store.myshopify.com');
    expect(normaliseShopDomain('https://My-Store.myshopify.com/admin')).toBe('my-store.myshopify.com');
    expect(normaliseShopDomain('https://admin.shopify.com/store/my-store/orders')).toBe('my-store.myshopify.com');
    expect(normaliseShopDomain('evil.com')).toBeNull();
    expect(normaliseShopDomain('my-store.myshopify.com.evil.com')).toBeNull();
  });

  it('verifies webhook signatures with the app secret', () => {
    const body = '{"id":1}';
    expect(verifyShopifyHmac(body, sign(body, 'secret'), 'secret')).toBe(true);
    expect(verifyShopifyHmac(body, sign(body, 'other'), 'secret')).toBe(false);
    expect(verifyShopifyHmac(body + ' ', sign(body, 'secret'), 'secret')).toBe(false);
    expect(verifyShopifyHmac(body, null, 'secret')).toBe(false);
    expect(verifyShopifyHmac(body, sign(body, ''), '')).toBe(false);
  });

  it('signs webhooks with the client secret or the legacy API secret', () => {
    expect(webhookSecretOf({ mode: 'client_credentials', clientId: 'id', clientSecret: 'cs' })).toBe('cs');
    expect(webhookSecretOf({ mode: 'legacy_token', accessToken: 'tok', apiSecret: 'as' })).toBe('as');
  });

  it('maps a COD order with shipping phone', () => {
    const o = mapShopifyOrder({
      id: 820982911946154500,
      name: '#1001',
      phone: null,
      customer: { first_name: 'Asha', last_name: 'Rao', phone: null },
      shipping_address: { phone: '98765 43210', name: 'Asha Rao' },
      total_price: '1499.00',
      currency: 'INR',
      payment_gateway_names: ['Cash on Delivery (COD)'],
      financial_status: 'pending',
      fulfillment_status: null,
      cancelled_at: null,
      order_status_url: 'https://shop/status',
      checkout_token: 'ct1',
      line_items: [{ title: 'Silk saree', quantity: 2 }],
    });
    expect(o).toMatchObject({
      externalId: '820982911946154500',
      number: '#1001',
      phone: '919876543210',
      customerName: 'Asha Rao',
      total: 1499,
      isCod: true,
      placed: true,
      shipped: false,
      cancelled: false,
      items: 'Silk saree ×2',
      checkoutToken: 'ct1',
    });
  });

  it('reads tracking and delivery from fulfilments, and cancellations', () => {
    const shipped = mapShopifyOrder({
      id: 1,
      fulfillment_status: 'fulfilled',
      fulfillments: [{ status: 'success', tracking_number: 'AWB1', tracking_urls: ['https://track/AWB1'], shipment_status: 'delivered' }],
    });
    expect(shipped).toMatchObject({ shipped: true, delivered: true, trackingNumber: 'AWB1', trackingUrl: 'https://track/AWB1' });
    expect(mapShopifyOrder({ id: 2, cancelled_at: '2026-12-18' }).cancelled).toBe(true);
    expect(trackingOf({ tracking_url: 'u', tracking_number: 'n' })).toEqual({ url: 'u', number: 'n', delivered: false });
  });

  it('maps checkouts and skips ones without a token', () => {
    expect(
      mapShopifyCheckout({
        token: 'tok',
        phone: '+919876543210',
        abandoned_checkout_url: 'https://shop/recover',
        total_price: '999',
        line_items: [{ title: 'Kurta', quantity: 1 }],
      }),
    ).toMatchObject({ token: 'tok', phone: '919876543210', checkoutUrl: 'https://shop/recover', total: 999, items: 'Kurta' });
    expect(mapShopifyCheckout({})).toBeNull();
  });
});

describe('WooCommerce', () => {
  it('only accepts public https shop addresses', () => {
    expect(normaliseStoreUrl('myshop.in')).toBe('https://myshop.in');
    expect(normaliseStoreUrl('https://MyShop.in/shop/wp-admin/')).toBe('https://myshop.in/shop');
    expect(normaliseStoreUrl('http://myshop.in')).toBeNull();
    expect(normaliseStoreUrl('https://127.0.0.1')).toBeNull();
    expect(normaliseStoreUrl('https://localhost')).toBeNull();
    expect(normaliseStoreUrl('https://intranet')).toBeNull();
    expect(normaliseStoreUrl('https://user:pass@myshop.in')).toBeNull();
    expect(normaliseStoreUrl('https://[::1]')).toBeNull();
  });

  it('verifies signatures and recognises the creation ping', () => {
    const body = '{"id":5}';
    expect(verifyWooSignature(body, sign(body, 'whsec'), 'whsec')).toBe(true);
    expect(verifyWooSignature(body, sign(body, 'nope'), 'whsec')).toBe(false);
    expect(isWooPing('webhook_id=12')).toBe(true);
    expect(isWooPing('{"id":5}')).toBe(false);
  });

  it('maps statuses: processing → placed, completed → shipped, cancelled, pending → not yet', () => {
    const base = {
      id: 77,
      number: '1077',
      currency: 'INR',
      total: '850.00',
      billing: { first_name: 'Ravi', last_name: 'K', phone: '9876543210' },
      payment_method: 'cod',
      payment_method_title: 'Cash on delivery',
      line_items: [{ name: 'Tea', quantity: 3 }],
    };
    expect(mapWooOrder({ ...base, status: 'processing' })).toMatchObject({
      externalId: '77',
      number: '#1077',
      phone: '919876543210',
      isCod: true,
      placed: true,
      shipped: false,
      items: 'Tea ×3',
    });
    expect(mapWooOrder({ ...base, status: 'completed' })).toMatchObject({ placed: true, shipped: true });
    expect(mapWooOrder({ ...base, status: 'cancelled' }).cancelled).toBe(true);
    expect(mapWooOrder({ ...base, status: 'pending', payment_method: 'razorpay', payment_method_title: 'Razorpay' })).toMatchObject({
      placed: false,
      isCod: false,
    });
  });

  it('reads Shipment Tracking plugin data', () => {
    const o = mapWooOrder({
      id: 1,
      status: 'completed',
      meta_data: [
        { key: '_wc_shipment_tracking_items', value: [{ tracking_number: 'DL1', custom_tracking_link: 'https://t/DL1' }] },
      ],
    });
    expect(o).toMatchObject({ trackingNumber: 'DL1', trackingUrl: 'https://t/DL1' });
  });
});

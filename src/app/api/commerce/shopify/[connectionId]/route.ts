import { after, NextResponse } from 'next/server'
import { mapShopifyCheckout, mapShopifyOrder, trackingOf, verifyShopifyHmac } from '@/lib/commerce/shopify'
import {
  firstDelivery,
  loadConnectionWithSecrets,
  processCheckout,
  processFulfillment,
  processOrder,
} from '@/lib/commerce/process'

export const dynamic = 'force-dynamic'

/**
 * POST /api/commerce/shopify/<connection id>  (Telesure R3)
 *
 * Shopify webhooks for one connected store. Verified with the custom
 * app's API secret (X-Shopify-Hmac-Sha256); retries are skipped by
 * X-Shopify-Webhook-Id. Answers 200 at once and does the work after the
 * response, so Shopify never times out and retries.
 */
export async function POST(request: Request, context: { params: Promise<{ connectionId: string }> }) {
  const { connectionId } = await context.params
  const raw = await request.text()

  const loaded = await loadConnectionWithSecrets(connectionId, 'shopify')
  if (!loaded) return NextResponse.json({ error: 'Unknown store' }, { status: 404 })
  const { connection, secrets } = loaded

  if (!verifyShopifyHmac(raw, request.headers.get('x-shopify-hmac-sha256'), secrets.apiSecret ?? '')) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: Record<string, unknown>
  try {
    body = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const topic = (request.headers.get('x-shopify-topic') ?? '').toLowerCase()
  if (!(await firstDelivery(connection.id, request.headers.get('x-shopify-webhook-id')))) {
    return NextResponse.json({ ok: true, duplicate: true })
  }

  after(async () => {
    try {
      if (topic.startsWith('orders/')) {
        await processOrder(connection, mapShopifyOrder(body))
      } else if (topic.startsWith('fulfillments/')) {
        if (body.order_id != null) {
          await processFulfillment(connection, String(body.order_id), trackingOf(body))
        }
      } else if (topic.startsWith('checkouts/')) {
        const checkout = mapShopifyCheckout(body)
        if (checkout) await processCheckout(connection, checkout)
      }
    } catch (err) {
      console.error('[shopify webhook] processing failed', connection.id, topic, err)
    }
  })

  return NextResponse.json({ ok: true })
}

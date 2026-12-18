import { after, NextResponse } from 'next/server'
import { isWooPing, mapWooOrder, verifyWooSignature } from '@/lib/commerce/woocommerce'
import { firstDelivery, loadConnectionWithSecrets, processOrder } from '@/lib/commerce/process'

export const dynamic = 'force-dynamic'

/**
 * POST /api/commerce/woocommerce/<connection id>  (Telesure R3)
 *
 * WooCommerce order webhooks for one connected store, verified with the
 * secret WACRM set when it created the webhook (X-WC-Webhook-Signature).
 * WooCommerce's creation ping ("webhook_id=12") is acknowledged.
 */
export async function POST(request: Request, context: { params: Promise<{ connectionId: string }> }) {
  const { connectionId } = await context.params
  const raw = await request.text()

  const loaded = await loadConnectionWithSecrets(connectionId, 'woocommerce')
  if (!loaded) return NextResponse.json({ error: 'Unknown store' }, { status: 404 })
  const { connection, secrets } = loaded

  if (isWooPing(raw)) return NextResponse.json({ ok: true })

  if (!verifyWooSignature(raw, request.headers.get('x-wc-webhook-signature'), secrets.webhookSecret)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: Record<string, unknown>
  try {
    body = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const topic = (request.headers.get('x-wc-webhook-topic') ?? '').toLowerCase()
  if (!topic.startsWith('order.') || body.id == null) return NextResponse.json({ ok: true, ignored: true })

  if (!(await firstDelivery(connection.id, request.headers.get('x-wc-webhook-delivery-id')))) {
    return NextResponse.json({ ok: true, duplicate: true })
  }

  after(async () => {
    try {
      await processOrder(connection, mapWooOrder(body))
    } catch (err) {
      console.error('[woocommerce webhook] processing failed', connection.id, topic, err)
    }
  })

  return NextResponse.json({ ok: true })
}

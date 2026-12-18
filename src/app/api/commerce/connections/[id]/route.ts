import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { loadConnectionWithSecrets } from '@/lib/commerce/process'
import { MAX_ABANDONED_MINUTES, MIN_ABANDONED_MINUTES, type StoreProvider } from '@/lib/commerce/events'
import { deleteShopifyWebhooks, shopifyAdminToken, type ShopifyCredentials } from '@/lib/commerce/shopify'
import { deleteWooWebhooks } from '@/lib/commerce/woocommerce'

export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

async function ownConnection(accountId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const { data } = await supabaseAdmin()
    .from('store_connections')
    .select('id, provider, store_url, settings, webhook_ids')
    .eq('id', id)
    .eq('account_id', accountId)
    .maybeSingle<{
      id: string
      provider: StoreProvider
      store_url: string
      settings: Record<string, unknown>
      webhook_ids: string[]
    }>()
  return data
}

/**
 * PATCH /api/commerce/connections/<id>  (admin+)
 * Body: { abandoned_cart_minutes } (Shopify only, 15 minutes to 72 hours).
 */
export async function PATCH(request: Request, context: Ctx) {
  try {
    const { accountId } = await requireRole('admin')
    const { id } = await context.params
    const conn = await ownConnection(accountId, id)
    if (!conn) return NextResponse.json({ error: 'Store not found.' }, { status: 404 })

    const body = (await request.json().catch(() => null)) as { abandoned_cart_minutes?: unknown } | null
    const minutes = Number(body?.abandoned_cart_minutes)
    if (!Number.isInteger(minutes) || minutes < MIN_ABANDONED_MINUTES || minutes > MAX_ABANDONED_MINUTES) {
      return NextResponse.json(
        { error: `Choose a delay between ${MIN_ABANDONED_MINUTES} minutes and ${MAX_ABANDONED_MINUTES / 60} hours.` },
        { status: 400 },
      )
    }
    const { error } = await supabaseAdmin()
      .from('store_connections')
      .update({ settings: { ...conn.settings, abandoned_cart_minutes: minutes } })
      .eq('id', conn.id)
    if (error) throw error
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * DELETE /api/commerce/connections/<id>  (admin+)
 * Removes the store's webhooks (best effort) and deletes the connection,
 * its keys, saved orders and checkouts.
 */
export async function DELETE(_request: Request, context: Ctx) {
  try {
    const { accountId } = await requireRole('admin')
    const { id } = await context.params
    const conn = await ownConnection(accountId, id)
    if (!conn) return NextResponse.json({ error: 'Store not found.' }, { status: 404 })

    const loaded = await loadConnectionWithSecrets(conn.id, conn.provider)
    const ids = Array.isArray(conn.webhook_ids) ? conn.webhook_ids.map(String) : []
    if (loaded && ids.length > 0) {
      if (conn.provider === 'shopify') {
        try {
          const shop = conn.store_url.replace('https://', '')
          const creds = JSON.parse(loaded.secrets.accessToken) as ShopifyCredentials
          await deleteShopifyWebhooks(shop, await shopifyAdminToken(shop, creds), ids)
        } catch (err) {
          // Revoked app or changed secret: Shopify drops webhooks of an
          // uninstalled app anyway. Disconnecting must still work.
          console.warn('[commerce] shopify webhook cleanup skipped', err)
        }
      } else {
        try {
          const keys = JSON.parse(loaded.secrets.accessToken) as { consumerKey: string; consumerSecret: string }
          await deleteWooWebhooks(conn.store_url, keys, ids)
        } catch (err) {
          console.warn('[commerce] woo webhook cleanup skipped', err)
        }
      }
    }

    const { error } = await supabaseAdmin().from('store_connections').delete().eq('id', conn.id)
    if (error) throw error
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

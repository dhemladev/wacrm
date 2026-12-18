import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { accountHasFeature } from '@/lib/platform/features'
import { encrypt } from '@/lib/whatsapp/encryption'
import { commerceCallbackUrl } from '@/lib/commerce/process'
import { DEFAULT_ABANDONED_MINUTES, type StoreProvider } from '@/lib/commerce/events'
import {
  fetchShop,
  normaliseShopDomain,
  registerShopifyWebhooks,
  shopifyAdminToken,
  ShopifyError,
  webhookSecretOf,
  type ShopifyCredentials,
} from '@/lib/commerce/shopify'
import {
  checkWooStore,
  normaliseStoreUrl,
  registerWooWebhooks,
  WooError,
} from '@/lib/commerce/woocommerce'

export const dynamic = 'force-dynamic'

const PUBLIC_COLUMNS =
  'id, provider, store_url, display_name, settings, status, last_event_at, last_error, created_at'

/**
 * GET /api/commerce/connections  (any member)
 * The account's connected stores, each with its 10 latest orders.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const { data: connections, error } = await supabase
      .from('store_connections')
      .select(PUBLIC_COLUMNS)
      .eq('account_id', accountId)
      .order('created_at', { ascending: true })
    if (error) throw error

    const { data: orders } = await supabase
      .from('store_orders')
      .select('id, connection_id, number, customer_name, total, currency, is_cod, cancelled, last_notified, created_at')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(100)

    const list = (connections ?? []).map((c) => ({
      ...c,
      recent_orders: (orders ?? []).filter((o) => o.connection_id === c.id).slice(0, 10),
    }))
    return NextResponse.json({ connections: list })
  } catch (err) {
    return toErrorResponse(err)
  }
}

function text(v: unknown, max = 500): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

/**
 * POST /api/commerce/connections  (admin+)
 *
 * Shopify:     { provider: 'shopify', shop, clientId, clientSecret }   (Dev Dashboard app)
 *              { provider: 'shopify', shop, accessToken, apiSecret }   (older admin-made app)
 * WooCommerce: { provider: 'woocommerce', storeUrl, consumerKey, consumerSecret }
 *
 * Checks the credentials against the store, saves them encrypted, and
 * registers the store's webhooks to this connection. Nothing is saved
 * if any step fails.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')

    if (!(await accountHasFeature(accountId, 'store_integrations'))) {
      return NextResponse.json(
        { error: 'Store integrations are not included in your plan. Contact Telesure to upgrade.', code: 'plan_feature' },
        { status: 403 },
      )
    }
    const limit = checkRateLimit(`store-connect:${accountId}`, RATE_LIMITS.storeConnect)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const provider = body?.provider as StoreProvider | undefined
    if (provider !== 'shopify' && provider !== 'woocommerce') {
      return NextResponse.json({ error: 'Choose Shopify or WooCommerce.' }, { status: 400 })
    }

    let storeUrl: string
    let displayName: string
    // Encrypted as one JSON blob; the webhook signing secret is kept
    // separately (api_secret_enc) for the webhook routes.
    let accessToken: string
    let apiSecret: string | null = null
    let shopifyToken: string | null = null

    if (provider === 'shopify') {
      const shop = normaliseShopDomain(text(body?.shop))
      if (!shop) {
        return NextResponse.json(
          { error: 'Enter your Shopify store address, for example my-store.myshopify.com.' },
          { status: 400 },
        )
      }
      let creds: ShopifyCredentials
      const legacyToken = text(body?.accessToken)
      if (legacyToken) {
        const legacySecret = text(body?.apiSecret)
        if (legacySecret.length < 16) {
          return NextResponse.json(
            { error: 'Paste the app\'s API secret key too. It is needed to verify Shopify\'s messages.' },
            { status: 400 },
          )
        }
        creds = { mode: 'legacy_token', accessToken: legacyToken, apiSecret: legacySecret }
      } else {
        const clientId = text(body?.clientId)
        const clientSecret = text(body?.clientSecret)
        if (clientId.length < 16 || clientSecret.length < 16) {
          return NextResponse.json(
            { error: 'Paste both the Client ID and the Client secret from the app\'s Settings page in the Shopify Dev Dashboard.' },
            { status: 400 },
          )
        }
        creds = { mode: 'client_credentials', clientId, clientSecret }
      }
      shopifyToken = await shopifyAdminToken(shop, creds)
      const info = await fetchShop(shop, shopifyToken)
      storeUrl = `https://${shop}`
      displayName = info.name || shop
      accessToken = JSON.stringify(creds)
      apiSecret = webhookSecretOf(creds)
    } else {
      const url = normaliseStoreUrl(text(body?.storeUrl, 300))
      const consumerKey = text(body?.consumerKey)
      const consumerSecret = text(body?.consumerSecret)
      if (!url) {
        return NextResponse.json(
          { error: 'Enter your shop\'s public address starting with https://, for example https://myshop.in.' },
          { status: 400 },
        )
      }
      if (!/^ck_[a-f0-9]{20,}$/i.test(consumerKey) || !/^cs_[a-f0-9]{20,}$/i.test(consumerSecret)) {
        return NextResponse.json(
          { error: 'Paste both WooCommerce keys: the consumer key starts with "ck_" and the consumer secret with "cs_".' },
          { status: 400 },
        )
      }
      const info = await checkWooStore(url, { consumerKey, consumerSecret })
      storeUrl = url
      displayName = info.name
      // Both halves are needed for every call; stored together, encrypted.
      accessToken = JSON.stringify({ consumerKey, consumerSecret })
    }

    const db = supabaseAdmin()
    const { data: existing } = await db
      .from('store_connections')
      .select('id, status')
      .eq('account_id', accountId)
      .eq('provider', provider)
      .eq('store_url', storeUrl)
      .maybeSingle<{ id: string; status: string }>()
    if (existing && existing.status !== 'disconnected') {
      return NextResponse.json(
        { error: `${displayName} is already connected. Disconnect it first to connect it again with new keys.` },
        { status: 409 },
      )
    }
    if (existing) await db.from('store_connections').delete().eq('id', existing.id)

    const { data: created, error: insertErr } = await db
      .from('store_connections')
      .insert({
        account_id: accountId,
        provider,
        store_url: storeUrl,
        display_name: displayName.slice(0, 200),
        settings: provider === 'shopify' ? { abandoned_cart_minutes: DEFAULT_ABANDONED_MINUTES } : {},
        created_by: userId,
      })
      .select('id')
      .single<{ id: string }>()
    if (insertErr || !created) {
      console.error('[commerce] connection insert failed', insertErr)
      return NextResponse.json({ error: 'Could not save the store. Try again.' }, { status: 500 })
    }

    const webhookSecret = randomBytes(32).toString('hex')
    const { error: secretErr } = await db.from('store_connection_secrets').insert({
      connection_id: created.id,
      access_token_enc: encrypt(accessToken),
      api_secret_enc: apiSecret ? encrypt(apiSecret) : null,
      webhook_secret_enc: encrypt(webhookSecret),
    })
    if (secretErr) {
      await db.from('store_connections').delete().eq('id', created.id)
      console.error('[commerce] secret insert failed', secretErr)
      return NextResponse.json({ error: 'Could not save the store keys. Try again.' }, { status: 500 })
    }

    const callback = commerceCallbackUrl(provider, created.id)
    let webhookIds: string[]
    try {
      if (provider === 'shopify') {
        webhookIds = await registerShopifyWebhooks(storeUrl.replace('https://', ''), shopifyToken ?? '', callback)
      } else {
        const keys = JSON.parse(accessToken) as { consumerKey: string; consumerSecret: string }
        webhookIds = await registerWooWebhooks(storeUrl, keys, callback, webhookSecret)
      }
    } catch (err) {
      await db.from('store_connections').delete().eq('id', created.id)
      throw err
    }

    await db.from('store_connections').update({ webhook_ids: webhookIds }).eq('id', created.id)

    return NextResponse.json({ id: created.id, display_name: displayName, provider })
  } catch (err) {
    if (err instanceof ShopifyError || err instanceof WooError) {
      return NextResponse.json({ error: err.message }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}

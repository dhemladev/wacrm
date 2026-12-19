import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { isLinkPreviewBot, SHORT_LINK_FALLBACK } from '@/lib/links/short-links'
import { deviceOf, prefillWithRef, WA_CODE_RE, waMeUrl } from '@/lib/growth/links'
import { ensureDisplayPhone } from '@/lib/whatsapp/display-phone'

type NumberRow = { id: string; phone_number_id: string | null; access_token: string | null; display_phone: string | null }
const NUMBER_COLS = 'id, phone_number_id, access_token, display_phone'

/**
 * Telesure R7: /w/<code> → wa.me with the pre-filled message and
 * "(ref <code>)". Real visits are counted; link-preview bots and HEAD
 * requests only redirect. No IP address or cookie is stored.
 */
export const dynamic = 'force-dynamic'

function redirectTo(location: string) {
  return NextResponse.redirect(location, {
    status: 302,
    headers: { 'Cache-Control': 'no-store, max-age=0', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' },
  })
}

async function handle(request: Request, code: string, count: boolean) {
  if (!WA_CODE_RE.test(code)) return redirectTo(SHORT_LINK_FALLBACK)
  const db = supabaseAdmin()
  const { data: link } = await db
    .from('wa_links')
    .select('id, account_id, prefill_text, whatsapp_config_id, enabled')
    .eq('code', code)
    .maybeSingle()
  const l = link as { id: string; account_id: string; prefill_text: string | null; whatsapp_config_id: string | null; enabled: boolean } | null
  if (!l || !l.enabled) return redirectTo(SHORT_LINK_FALLBACK)

  let q = db.from('whatsapp_config').select(NUMBER_COLS).eq('account_id', l.account_id)
  q = l.whatsapp_config_id ? q.eq('id', l.whatsapp_config_id) : q.eq('is_default', true)
  const { data: cfg } = await q.maybeSingle()
  let phone = cfg ? await ensureDisplayPhone(db, cfg as NumberRow) : null
  if (!phone && l.whatsapp_config_id) {
    // The chosen number was removed: fall back to the main number.
    const { data: main } = await db.from('whatsapp_config').select(NUMBER_COLS).eq('account_id', l.account_id).eq('is_default', true).maybeSingle()
    phone = main ? await ensureDisplayPhone(db, main as NumberRow) : null
  }
  if (!phone || phone.replace(/\D/g, '').length < 8) return redirectTo(SHORT_LINK_FALLBACK)

  if (count) {
    const url = new URL(request.url)
    const page = url.searchParams.get('p')
    const { error } = await db.rpc('record_wa_link_click', {
      p_link_id: l.id,
      p_referrer: request.headers.get('referer'),
      p_page: page && /^https?:\/\//i.test(page) ? page : null,
      p_device: deviceOf(request.headers.get('user-agent')),
    })
    if (error) console.error('[wa-link] record click failed:', error.message)
  }
  return redirectTo(waMeUrl(phone, prefillWithRef(l.prefill_text, code)))
}

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  return handle(request, code, !isLinkPreviewBot(request.headers.get('user-agent')))
}

export async function HEAD(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  return handle(request, code, false)
}

import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accountHasFeature } from '@/lib/platform/features'
import { canUseAccount, type EffectiveStatus } from '@/lib/platform/access'
import { publicWidgetConfig, WA_CODE_RE } from '@/lib/growth/links'

/**
 * Telesure R7: settings for the website chat widget (public, cached 5
 * minutes, any site may read it). Only what the button shows.
 */
export const dynamic = 'force-dynamic'

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' }

function notFound() {
  return NextResponse.json({ enabled: false }, { status: 404, headers: { ...CORS, 'Cache-Control': 'public, max-age=60' } })
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS })
}

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  if (!WA_CODE_RE.test(code)) return notFound()
  const db = supabaseAdmin()
  const { data } = await db.from('wa_links').select('account_id, code, kind, enabled, prefill_text, widget').eq('code', code).maybeSingle()
  const link = data as { account_id: string; code: string; kind: string; enabled: boolean; prefill_text: string | null; widget: unknown } | null
  if (!link || link.kind !== 'widget' || !link.enabled) return notFound()
  const [{ data: access }, allowed] = await Promise.all([
    db.rpc('account_access', { p_account_id: link.account_id }),
    accountHasFeature(link.account_id, 'website_widget'),
  ])
  const status = ((access as { status?: EffectiveStatus } | null)?.status ?? 'pending') as EffectiveStatus
  if (!allowed || !canUseAccount(status)) return notFound()
  const origin = new URL(request.url).origin
  return NextResponse.json({ enabled: true, ...publicWidgetConfig(link, origin) }, { headers: { ...CORS, 'Cache-Control': 'public, max-age=300' } })
}

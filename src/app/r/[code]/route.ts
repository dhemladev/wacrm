import { after, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import {
  isLinkPreviewBot,
  LINK_CODE_RE,
  SHORT_LINK_FALLBACK,
} from '@/lib/links/short-links'

/**
 * Telesure click tracking (R2 M2): /r/<code> → the tracked button's
 * real destination. Real visits are counted (first click per message
 * also marks the broadcast recipient and fires "Link clicked"
 * automations); link-preview bots and HEAD requests only redirect.
 * No IP address or cookie is stored.
 */
export const dynamic = 'force-dynamic'

type ClickResult = {
  destination: string
  counted: boolean
  first?: boolean
  account_id?: string
  contact_id?: string | null
} | null

function redirectTo(location: string) {
  return NextResponse.redirect(location, {
    status: 302,
    headers: {
      'Cache-Control': 'no-store, max-age=0',
      'X-Robots-Tag': 'noindex, nofollow',
      'Referrer-Policy': 'no-referrer',
    },
  })
}

async function handle(code: string, count: boolean) {
  if (!LINK_CODE_RE.test(code)) return redirectTo(SHORT_LINK_FALLBACK)

  const { data, error } = await supabaseAdmin().rpc('record_link_click', {
    p_code: code,
    p_count: count,
  })
  if (error) {
    console.error('[short-link] record_link_click failed:', error.message)
    return redirectTo(SHORT_LINK_FALLBACK)
  }
  const click = data as ClickResult
  if (!click?.destination) return redirectTo(SHORT_LINK_FALLBACK)

  if (click.counted && click.first && click.account_id && click.contact_id) {
    const accountId = click.account_id
    const contactId = click.contact_id
    // Run "Link clicked" automations after the visitor is on their way.
    after(async () => {
      try {
        const { runAutomationsForTrigger } = await import('@/lib/automations/engine')
        await runAutomationsForTrigger({
          accountId,
          triggerType: 'link_clicked',
          contactId,
          context: { vars: { link_code: code, link_destination: click.destination } },
        })
      } catch (err) {
        console.error('[short-link] link_clicked automations failed:', err)
      }
    })
  }

  return redirectTo(click.destination)
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ code: string }> },
) {
  const { code } = await params
  return handle(code, !isLinkPreviewBot(request.headers.get('user-agent')))
}

export async function HEAD(
  _request: Request,
  { params }: { params: Promise<{ code: string }> },
) {
  const { code } = await params
  return handle(code, false)
}

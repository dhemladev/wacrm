import { NextResponse } from 'next/server'
import {
  ForbiddenError,
  UnauthorizedError,
  toErrorResponse,
} from '@/lib/auth/account'
import { metaApiBase } from '@/lib/whatsapp/meta-version'
import { normalizeStatus } from '@/lib/whatsapp/template-status-normalize'
import type { CarouselCard, TemplateButton, TemplateSampleValues } from '@/types'
import {
  loadWabaCredentials,
  requireTemplateAdmin,
} from '@/lib/whatsapp/template-route-helpers'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * Sync message templates from Meta → local message_templates table.
 *
 * The local catalog stores Meta's status enum verbatim (APPROVED /
 * PENDING / REJECTED / PAUSED / DISABLED / IN_APPEAL / PENDING_DELETION)
 * so the edit / resubmit / delete flows can distinguish recoverable
 * states (PAUSED) from terminal ones (DISABLED) and so webhook events
 * land 1:1 without a translation table.
 *
 * Locally-created templates (no Meta counterpart) are NOT deleted —
 * they remain visible so the user can notice drift and clean up.
 */

const META_API_BASE = metaApiBase()

interface MetaButton {
  type: string
  text: string
  url?: string
  phone_number?: string
  example?: string[] | string
  /** FLOW buttons (Telesure R4 WhatsApp Forms). */
  flow_id?: string | number
}

interface MetaTemplateComponent {
  type: string
  text?: string
  format?: string
  buttons?: MetaButton[]
  example?: {
    header_text?: string[]
    header_handle?: string[]
    body_text?: string[][]
  }
  /** CAROUSEL only. */
  cards?: { components?: MetaTemplateComponent[] }[]
}

/**
 * Telesure R2 M3: read a carousel made outside WACRM. Meta returns each
 * card's sample media as a URL in example.header_handle, which becomes
 * the card's media. Returns null when there is no usable carousel.
 */
function parseCarouselCards(component: MetaTemplateComponent | undefined): CarouselCard[] | null {
  if (!component?.cards?.length) return null
  const cards: CarouselCard[] = []
  for (const card of component.cards) {
    const parts = card.components ?? []
    const header = parts.find((c) => c.type?.toUpperCase() === 'HEADER')
    const body = parts.find((c) => c.type?.toUpperCase() === 'BODY')
    const buttons = parts.find((c) => c.type?.toUpperCase() === 'BUTTONS')
    const format = header?.format?.toUpperCase()
    const mediaUrl = header?.example?.header_handle?.[0]
    if ((format !== 'IMAGE' && format !== 'VIDEO') || !mediaUrl) return null
    cards.push({
      header_type: format === 'VIDEO' ? 'video' : 'image',
      media_url: mediaUrl,
      ...(body?.text ? { body_text: body.text, body_examples: body.example?.body_text?.[0] ?? [] } : {}),
      buttons: parseButtons(buttons?.buttons).filter(
        (b): b is CarouselCard['buttons'][number] =>
          b.type === 'QUICK_REPLY' || b.type === 'URL' || b.type === 'PHONE_NUMBER',
      ),
    })
  }
  return cards.length >= 2 ? cards : null
}

interface MetaTemplate {
  id: string
  name: string
  language: string
  status: string
  category: string
  components?: MetaTemplateComponent[]
  quality_score?: { score?: string } | string
}

function normalizeCategory(
  meta: string,
): 'Marketing' | 'Utility' | 'Authentication' {
  const upper = meta.toUpperCase()
  if (upper === 'UTILITY') return 'Utility'
  if (upper === 'AUTHENTICATION') return 'Authentication'
  return 'Marketing'
}

function normalizeQualityScore(
  raw: MetaTemplate['quality_score'],
): 'GREEN' | 'YELLOW' | 'RED' | null {
  const score =
    typeof raw === 'string' ? raw : raw?.score ? String(raw.score) : null
  if (!score) return null
  const upper = score.toUpperCase()
  return upper === 'GREEN' || upper === 'YELLOW' || upper === 'RED'
    ? (upper as 'GREEN' | 'YELLOW' | 'RED')
    : null
}

function parseButtons(metaButtons: MetaButton[] | undefined): TemplateButton[] {
  if (!metaButtons?.length) return []
  const out: TemplateButton[] = []
  for (const b of metaButtons) {
    switch (b.type?.toUpperCase()) {
      case 'QUICK_REPLY':
        out.push({ type: 'QUICK_REPLY', text: b.text })
        break
      case 'URL':
        out.push({
          type: 'URL',
          text: b.text,
          url: b.url ?? '',
          example: Array.isArray(b.example) ? b.example[0] : b.example,
        })
        break
      case 'PHONE_NUMBER':
        out.push({
          type: 'PHONE_NUMBER',
          text: b.text,
          phone_number: b.phone_number ?? '',
        })
        break
      case 'COPY_CODE':
        out.push({
          type: 'COPY_CODE',
          text: b.text,
          example: Array.isArray(b.example) ? b.example[0] ?? '' : b.example ?? '',
        })
        break
      case 'FLOW':
        // Telesure R4: form_id is filled in by the caller from flow_id.
        if (b.flow_id) out.push({ type: 'FLOW', text: b.text, form_id: '', flow_id: String(b.flow_id) })
        break
      // OTP etc — out of scope for v1; drop silently.
    }
  }
  return out
}

function extractSampleValues(
  body: MetaTemplateComponent | undefined,
  header: MetaTemplateComponent | undefined,
): TemplateSampleValues | null {
  // Meta returns body_text as a 2D array — one row per example set.
  // We take the first row (most templates have exactly one).
  const bodySample = body?.example?.body_text?.[0]
  const headerSample = header?.example?.header_text
  if (!bodySample?.length && !headerSample?.length) return null
  const sv: TemplateSampleValues = {}
  if (bodySample?.length) sv.body = bodySample
  if (headerSample?.length) sv.header = headerSample
  return sv
}

export async function POST() {
  try {
    // Rewrites the account's template catalog: admin-only (migration 017).
    const auth = await requireTemplateAdmin()
    if (!auth.ok) return auth.response
    const { supabase, accountId, userId } = auth.ctx

    const creds = await loadWabaCredentials(supabase, accountId)
    if (!creds.ok) return creds.response
    const { wabaId, accessToken } = creds

    const metaTemplates: MetaTemplate[] = []
    let nextUrl:
      | string
      | null = `${META_API_BASE}/${wabaId}/message_templates?limit=100&fields=id,name,language,status,category,components,quality_score`
    const PAGE_CAP = 20
    let pageCount = 0

    while (nextUrl && pageCount < PAGE_CAP) {
      pageCount++
      const metaRes: Response = await fetch(nextUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
      })

      if (!metaRes.ok) {
        let metaErr = t('templates.metaApiStatus', { status: metaRes.status })
        try {
          const body = await metaRes.json()
          if (body?.error?.message) metaErr = body.error.message
        } catch {
          // response wasn't JSON — keep the fallback
        }
        return NextResponse.json({ error: metaErr }, { status: 502 })
      }

      const metaBody: {
        data?: MetaTemplate[]
        paging?: { next?: string }
      } = await metaRes.json()
      if (metaBody.data) metaTemplates.push(...metaBody.data)
      nextUrl = metaBody.paging?.next ?? null
    }

    // Telesure R4: map Form buttons back to this account's forms (only
    // looked up when some template has one).
    const hasFlowButton = metaTemplates.some((tpl) =>
      (tpl.components ?? []).some((c) => (c.buttons ?? []).some((b) => b.type?.toUpperCase() === 'FLOW')),
    )
    const formByFlow = new Map<string, string>()
    if (hasFlowButton) {
      const { data: formRows } = await supabase
        .from('whatsapp_forms')
        .select('id, meta_flow_id')
        .eq('account_id', accountId)
      for (const r of (formRows ?? []) as { id: string; meta_flow_id: string | null }[]) {
        if (r.meta_flow_id) formByFlow.set(r.meta_flow_id, r.id)
      }
    }

    let inserted = 0
    let updated = 0
    const errors: { name: string; language: string; message: string }[] = []

    for (const t of metaTemplates) {
      const body = (t.components ?? []).find((c) => c.type === 'BODY')
      const header = (t.components ?? []).find((c) => c.type === 'HEADER')
      const footer = (t.components ?? []).find((c) => c.type === 'FOOTER')
      const buttons = (t.components ?? []).find((c) => c.type === 'BUTTONS')

      const parsedButtons = parseButtons(buttons?.buttons).map((b) =>
        b.type === 'FLOW' ? { ...b, form_id: formByFlow.get(b.flow_id ?? '') ?? '' } : b,
      )
      const carouselCards = parseCarouselCards(
        (t.components ?? []).find((c) => c.type?.toUpperCase() === 'CAROUSEL'),
      )
      const sampleValues = extractSampleValues(body, header)

      const headerFormat = header?.format?.toUpperCase()
      const headerType =
        headerFormat === 'TEXT' ||
        headerFormat === 'IMAGE' ||
        headerFormat === 'VIDEO' ||
        headerFormat === 'DOCUMENT'
          ? headerFormat.toLowerCase()
          : null

      const row = {
        // Account tenancy. account_id is NOT NULL on message_templates
        // post-017, so an INSERT without it errors.
        account_id: accountId,
        name: t.name,
        category: normalizeCategory(t.category),
        language: t.language,
        header_type: headerType,
        header_content: header?.text ?? null,
        header_handle: header?.example?.header_handle?.[0] ?? null,
        body_text: body?.text ?? '',
        footer_text: footer?.text ?? null,
        buttons: parsedButtons.length ? parsedButtons : null,
        sample_values: sampleValues,
        status: normalizeStatus(t.status),
        meta_template_id: t.id,
        quality_score: normalizeQualityScore(t.quality_score),
        updated_at: new Date().toISOString(),
      }

      const { data: matches, error: lookupErr } = await supabase
        .from('message_templates')
        .select('id')
        .eq('account_id', accountId)
        .eq('name', t.name)
        .eq('language', t.language)
        .order('updated_at', { ascending: false })
        .order('id')
        .limit(1)
      const existing = matches?.[0]

      if (lookupErr) {
        errors.push({
          name: t.name,
          language: t.language,
          message: lookupErr.message,
        })
        continue
      }

      if (existing?.id) {
        const { error: updErr } = await supabase
          .from('message_templates')
          .update(row)
          .eq('id', existing.id)
        if (updErr) {
          errors.push({
            name: t.name,
            language: t.language,
            message: updErr.message,
          })
        } else {
          updated++
        }
      } else {
        const { error: insErr } = await supabase
          .from('message_templates')
          // Carousel media is only taken from Meta for a new row: an
          // existing row keeps the media WACRM stored for sending.
          .insert({ ...row, user_id: userId, ...(carouselCards ? { carousel_cards: carouselCards } : {}) })
        if (insErr) {
          errors.push({
            name: t.name,
            language: t.language,
            message: insErr.message,
          })
        } else {
          inserted++
        }
      }
    }

    return NextResponse.json({
      success: errors.length === 0,
      total: metaTemplates.length,
      inserted,
      updated,
      errors,
      truncated: pageCount >= PAGE_CAP && nextUrl !== null,
    })
  } catch (error) {
    // Auth failures map to 401/403 rather than being folded into the
    // generic 500 below, which surfaces `error.message` as a sync failure.
    if (
      error instanceof UnauthorizedError ||
      error instanceof ForbiddenError
    ) {
      return toErrorResponse(error)
    }
    console.error('Error syncing WhatsApp templates:', error)
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : t('templates.syncFailed'),
      },
      { status: 500 },
    )
  }
}

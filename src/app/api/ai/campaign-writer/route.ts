import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import { logAiUsage } from '@/lib/ai/usage'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { AiError } from '@/lib/ai/types'
import { buildWriterPrompt, parseBrief, parseDrafts } from '@/lib/ai/campaign-writer'
import { accountHasFeature } from '@/lib/platform/features'

const BRIEF_ERRORS: Record<string, string> = {
  offerRequired: 'Describe the offer or message in at least a few words.',
  ctaUrlInvalid: 'Enter the full link for the button, starting with https://.',
  ctaPhoneInvalid: 'Enter the phone number with country code, e.g. +919876543210.',
}

/**
 * POST /api/ai/campaign-writer  (admin+, like creating templates)
 *
 * Body: { offer, audience?, brand?, tone?, language?, category?, cta?,
 *         ctaUrl?, ctaPhone? }
 * Returns: { drafts: WriterDraft[] } — up to three template drafts that
 * already pass Meta's template rules. Nothing is saved or submitted;
 * the client picks one in the template builder.
 *
 * Telesure R2 M4: runs on the account's own AI key (Settings → AI
 * agent) and needs the plan's `ai` feature.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')

    if (!(await accountHasFeature(accountId, 'ai'))) {
      return NextResponse.json(
        { error: 'The AI campaign writer is not included in your plan. Contact Telesure to upgrade.', code: 'plan_feature' },
        { status: 403 },
      )
    }

    const limit = checkRateLimit(`ai-writer:${accountId}`, RATE_LIMITS.aiCampaignWriter)
    if (!limit.success) return rateLimitResponse(limit)

    const parsed = parseBrief(await request.json().catch(() => null))
    if (!parsed.ok) {
      return NextResponse.json({ error: BRIEF_ERRORS[parsed.error], code: parsed.error }, { status: 400 })
    }

    // The writer works whether or not the auto-reply assistant is
    // switched on; it only needs a saved key.
    const config = await loadAiConfig(supabase, accountId, { requireActive: false }).catch((err) => {
      console.error('[ai/campaign-writer] loadAiConfig error:', err)
      throw new AiError('The saved AI key could not be read. Enter it again under AI agent.', {
        code: 'key_decrypt_failed',
        status: 400,
      })
    })
    if (!config) {
      return NextResponse.json(
        { error: 'Add your AI provider key under AI agent first.', code: 'ai_not_configured' },
        { status: 400 },
      )
    }

    const { systemPrompt, userMessage } = buildWriterPrompt(parsed.brief)
    const { text, usage } = await generateReply({
      config,
      systemPrompt,
      messages: [{ role: 'user', content: userMessage }],
      maxTokens: 3000,
    })

    try {
      void logAiUsage(supabaseAdmin(), {
        accountId,
        conversationId: null,
        mode: 'draft',
        provider: config.provider,
        model: config.model,
        usage,
      })
    } catch (logErr) {
      console.error('[ai/campaign-writer] usage log skipped:', logErr)
    }

    const drafts = parseDrafts(text, parsed.brief)
    if (drafts.length === 0) {
      return NextResponse.json(
        { error: 'The AI did not return usable drafts. Try again or add more detail.', code: 'no_drafts' },
        { status: 502 },
      )
    }
    return NextResponse.json({ drafts })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}

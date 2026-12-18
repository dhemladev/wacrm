import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { daysUntilSunset, fetchMmOnboardingStatus, MM_CLOUD_API_SUNSET } from '@/lib/whatsapp/marketing-messages'
import { metaApiBase } from '@/lib/whatsapp/meta-version'

export const dynamic = 'force-dynamic'

/**
 * GET /api/whatsapp/marketing-messages  (any member)
 * The WABA's Marketing Messages API onboarding status, read live from
 * Meta (falls back to the cached value) and the Cloud API cut-off.
 */
export async function GET() {
  try {
    const { accountId, userId } = await getCurrentAccount()
    const limit = checkRateLimit(`mm-status:${userId}`, RATE_LIMITS.whatsappHealth)
    if (!limit.success) return rateLimitResponse(limit)

    const db = supabaseAdmin()
    const { data: config } = await db
      .from('whatsapp_config')
      .select('id, waba_id, access_token, status, mm_api_status, mm_api_checked_at')
      .eq('account_id', accountId)
      .eq('is_default', true)
      .limit(1)
      .maybeSingle()

    const base = { sunset: MM_CLOUD_API_SUNSET, daysLeft: daysUntilSunset() }
    if (!config || config.status !== 'connected' || !config.waba_id) {
      return NextResponse.json({ ...base, status: 'NOT_CONNECTED', checkedAt: null })
    }
    try {
      const status = await fetchMmOnboardingStatus(metaApiBase(), config.waba_id, decrypt(config.access_token))
      const checkedAt = new Date().toISOString()
      await db.from('whatsapp_config').update({ mm_api_status: status, mm_api_checked_at: checkedAt }).eq('id', config.id)
      return NextResponse.json({ ...base, status, checkedAt })
    } catch (err) {
      console.warn('[mm-status] lookup failed:', err instanceof Error ? err.message : err)
      return NextResponse.json({
        ...base,
        status: config.mm_api_status ?? 'UNKNOWN',
        checkedAt: config.mm_api_checked_at,
        stale: true,
      })
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}

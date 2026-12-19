import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accountHasFeature } from '@/lib/platform/features'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  completeEmbeddedSignup,
  embeddedSignupPublicConfig,
  isCoexistenceEnabled,
  isEmbeddedSignupEnabled,
  parseSignupInput,
  SignupError,
} from '@/lib/whatsapp/embedded-signup'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** GET: is self-serve connect available here? (public app/config IDs only) */
export async function GET() {
  try {
    const { accountId } = await getCurrentAccount()
    const enabled = isEmbeddedSignupEnabled() && (await accountHasFeature(accountId, 'embedded_signup'))
    // Telesure R7: offer "I already use the WhatsApp Business app" too.
    const coexistence = enabled && isCoexistenceEnabled() && (await accountHasFeature(accountId, 'coexistence'))
    return NextResponse.json(enabled ? { enabled: true, coexistence, ...embeddedSignupPublicConfig() } : { enabled: false })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** POST { code, waba_id, phone_number_id }: finish the Facebook sign-up and save the number. */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    if (!isEmbeddedSignupEnabled() || !(await accountHasFeature(accountId, 'embedded_signup'))) {
      return NextResponse.json({ error: 'Connecting with Facebook is not available yet.' }, { status: 404 })
    }
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)
    const db = supabaseAdmin()
    try {
      const input = parseSignupInput(await request.json().catch(() => null))
      if (input.coexistence && !(isCoexistenceEnabled() && (await accountHasFeature(accountId, 'coexistence')))) {
        return NextResponse.json({ error: 'Connecting a WhatsApp Business app number is not available yet.' }, { status: 404 })
      }
      const result = await completeEmbeddedSignup(db, { accountId, userId }, input)
      return NextResponse.json({ ok: true, ...result })
    } catch (err) {
      if (err instanceof SignupError) {
        await db.from('embedded_signup_attempts').insert({ account_id: accountId, user_id: userId, status: 'error', step: err.step, error: err.message.slice(0, 500) })
        return NextResponse.json({ error: err.message, step: err.step }, { status: err.status })
      }
      throw err
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}

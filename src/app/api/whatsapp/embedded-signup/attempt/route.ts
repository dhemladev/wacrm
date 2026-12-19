import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { isEmbeddedSignupEnabled } from '@/lib/whatsapp/embedded-signup'

export const dynamic = 'force-dynamic'

/** POST { status: 'cancelled' | 'error', step?, error? }: record where a Facebook sign-up stopped. */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    if (!isEmbeddedSignupEnabled()) return NextResponse.json({ ok: false }, { status: 404 })
    const b = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
    const status = b.status === 'error' ? 'error' : 'cancelled'
    const step = typeof b.step === 'string' ? b.step.slice(0, 60) : null
    const error = typeof b.error === 'string' ? b.error.slice(0, 500) : null
    await supabaseAdmin().from('embedded_signup_attempts').insert({ account_id: accountId, user_id: userId, status, step, error })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

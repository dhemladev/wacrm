import { NextResponse } from 'next/server'
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { listWabaPhoneNumbers, registerPhoneNumber, verifyPhoneNumber } from '@/lib/whatsapp/meta-api'
import { explainMetaError, metaErrorPayload } from '@/lib/whatsapp/meta-error-explain'
import { isNumericMetaId, phoneNumberBelongsToWaba } from '@/lib/whatsapp/waba-pairing'
import { decrypt } from '@/lib/whatsapp/encryption'
import { loadDefaultConfig } from '@/lib/whatsapp/numbers'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { writeAudit } from '@/lib/audit/write'

export const dynamic = 'force-dynamic'

const NUMBER_COLUMNS = 'id, label, display_phone, phone_number_id, status, is_default, registered_at, last_registration_error, created_at'

/** GET /api/whatsapp/numbers: the workspace's numbers, with open chat counts and the plan limit. */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('whatsapp_config')
      .select(NUMBER_COLUMNS)
      .eq('account_id', accountId)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: true })
    if (error) throw error
    const db = supabaseAdmin()
    const numbers = await Promise.all(
      (data ?? []).map(async (n) => {
        const { count } = await db
          .from('conversations')
          .select('id', { count: 'exact', head: true })
          .eq('account_id', accountId)
          .eq('whatsapp_config_id', n.id)
          .neq('status', 'closed')
        return { ...n, open_chats: count ?? 0 }
      }),
    )
    const { data: limit } = await db.rpc('account_limit', { p_account_id: accountId, p_limit: 'max_numbers' })
    return NextResponse.json({ numbers, limit: typeof limit === 'number' ? limit : null })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/whatsapp/numbers  { phone_number_id, label?, pin? }  (admin)
 * Adds another number from the main number's WABA. Uses the WABA's
 * saved token; the WABA is already subscribed to the app.
 */
export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`whatsapp-admin:${userId}`, RATE_LIMITS.whatsappAdmin)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as { phone_number_id?: unknown; label?: unknown; pin?: unknown } | null
    const phoneNumberId = typeof body?.phone_number_id === 'string' ? body.phone_number_id.trim() : ''
    const label = typeof body?.label === 'string' ? body.label.trim().slice(0, 40) : ''
    const pin = typeof body?.pin === 'string' ? body.pin.trim() : ''
    if (!isNumericMetaId(phoneNumberId)) {
      return NextResponse.json({ error: 'Enter the Phone number ID from WhatsApp Manager (digits only).', field: 'phone_number_id' }, { status: 400 })
    }
    if (pin && !/^\d{6}$/.test(pin)) {
      return NextResponse.json({ error: 'The two-step PIN is 6 digits.', field: 'pin' }, { status: 400 })
    }

    const db = supabaseAdmin()
    const main = await loadDefaultConfig(db, accountId)
    if (!main) {
      return NextResponse.json({ error: 'Connect your main WhatsApp number first.' }, { status: 400 })
    }
    if (!main.waba_id) {
      return NextResponse.json({ error: 'Add the WABA ID to your main number first (Settings → WhatsApp → API credentials).' }, { status: 400 })
    }
    const { data: taken } = await db.from('whatsapp_config').select('account_id').eq('phone_number_id', phoneNumberId).maybeSingle()
    if (taken) {
      return NextResponse.json(
        { error: taken.account_id === accountId ? 'This number is already connected here.' : 'This number is connected to another workspace.' },
        { status: 409 },
      )
    }

    const accessToken = decrypt(main.access_token)
    const ctx = { phoneNumberId, wabaId: main.waba_id }
    let phoneInfo: { display_phone_number?: string; verified_name?: string }
    try {
      const wabaNumbers = await listWabaPhoneNumbers({ wabaId: main.waba_id, accessToken })
      if (!phoneNumberBelongsToWaba(wabaNumbers, phoneNumberId)) {
        return NextResponse.json(
          { error: 'That number is not in your WhatsApp Business Account. Add it in WhatsApp Manager first, then copy its Phone number ID.', field: 'phone_number_id' },
          { status: 400 },
        )
      }
      phoneInfo = await verifyPhoneNumber({ phoneNumberId, accessToken })
    } catch (err) {
      const explained = explainMetaError(err, 'verify_number', ctx)
      return NextResponse.json({ error: explained.summary, meta: metaErrorPayload(explained) }, { status: 400 })
    }

    let registeredAt: string | null = null
    let registrationError: string | null = null
    if (pin) {
      try {
        await registerPhoneNumber({ phoneNumberId, accessToken, pin })
        registeredAt = new Date().toISOString()
      } catch (err) {
        registrationError = explainMetaError(err, 'register', ctx).summary
      }
    }

    const { data: created, error } = await db
      .from('whatsapp_config')
      .insert({
        account_id: accountId,
        user_id: userId,
        phone_number_id: phoneNumberId,
        waba_id: main.waba_id,
        access_token: main.access_token,
        verify_token: main.verify_token,
        is_default: false,
        label: label || null,
        display_phone: phoneInfo.display_phone_number?.slice(0, 32) ?? null,
        status: registrationError ? 'disconnected' : 'connected',
        connected_at: registrationError ? null : new Date().toISOString(),
        registered_at: registeredAt,
        subscribed_apps_at: main.subscribed_apps_at ?? null,
        last_registration_error: registrationError,
        mirror_inbound_media: main.mirror_inbound_media ?? true,
      })
      .select(NUMBER_COLUMNS)
      .single()
    if (error) {
      const hint = (error as { hint?: string }).hint
      if (hint === 'plan_limit_numbers' || hint === 'numbers_same_waba') {
        return NextResponse.json({ error: error.message, code: hint }, { status: 403 })
      }
      console.error('[numbers] insert failed:', error.message)
      return NextResponse.json({ error: 'Could not save the number.' }, { status: 500 })
    }
    await writeAudit(db, {
      accountId,
      actorId: userId,
      action: 'whatsapp_number.added',
      targetType: 'whatsapp_number',
      targetId: created.id,
      summary: [label, phoneInfo.display_phone_number].filter(Boolean).join(' · ') || phoneNumberId,
    })
    return NextResponse.json({ number: created, registration_error: registrationError })
  } catch (err) {
    return toErrorResponse(err)
  }
}

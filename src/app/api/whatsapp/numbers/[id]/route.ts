import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { writeAudit } from '@/lib/audit/write'

export const dynamic = 'force-dynamic'

/** PATCH /api/whatsapp/numbers/:id  { label?, make_default? }  (admin) */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const { id } = await params
    const body = (await request.json().catch(() => null)) as { label?: unknown; make_default?: unknown } | null
    const db = supabaseAdmin()
    const { data: row } = await db.from('whatsapp_config').select('id, is_default, label, display_phone').eq('id', id).eq('account_id', accountId).maybeSingle()
    if (!row) return NextResponse.json({ error: 'Number not found.' }, { status: 404 })
    const summary = [row.label, row.display_phone].filter(Boolean).join(' · ') || id

    if (body && 'label' in body) {
      const label = typeof body.label === 'string' ? body.label.trim().slice(0, 40) : ''
      const { error } = await db.from('whatsapp_config').update({ label: label || null }).eq('id', id)
      if (error) return NextResponse.json({ error: 'Could not rename the number.' }, { status: 500 })
      await writeAudit(db, { accountId, actorId: userId, action: 'whatsapp_number.renamed', targetType: 'whatsapp_number', targetId: id, summary: label || summary })
    }

    if (body?.make_default === true && !row.is_default) {
      // One main number per workspace: clear the old one first.
      const { error: clearErr } = await db
        .from('whatsapp_config')
        .update({ is_default: false })
        .eq('account_id', accountId)
        .eq('is_default', true)
      if (clearErr) return NextResponse.json({ error: 'Could not change the main number.' }, { status: 500 })
      const { error } = await db.from('whatsapp_config').update({ is_default: true }).eq('id', id)
      if (error) return NextResponse.json({ error: 'Could not change the main number.' }, { status: 500 })
      await writeAudit(db, { accountId, actorId: userId, action: 'whatsapp_number.made_main', targetType: 'whatsapp_number', targetId: id, summary })
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * DELETE /api/whatsapp/numbers/:id  (admin)
 * Removes an extra number. Its chats stay as history (and replies to
 * them go out from the main number). The main number is changed or
 * reset in API credentials instead.
 */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const { id } = await params
    const db = supabaseAdmin()
    const { data: row } = await db.from('whatsapp_config').select('id, is_default, label, display_phone').eq('id', id).eq('account_id', accountId).maybeSingle()
    if (!row) return NextResponse.json({ error: 'Number not found.' }, { status: 404 })
    if (row.is_default) {
      return NextResponse.json({ error: 'This is your main number. Make another number main first.' }, { status: 400 })
    }
    const { error } = await db.from('whatsapp_config').delete().eq('id', id).eq('account_id', accountId)
    if (error) {
      console.error('[numbers] delete failed:', error.message)
      return NextResponse.json({ error: 'Could not remove the number.' }, { status: 500 })
    }
    await writeAudit(db, {
      accountId,
      actorId: userId,
      action: 'whatsapp_number.removed',
      targetType: 'whatsapp_number',
      targetId: id,
      summary: [row.label, row.display_phone].filter(Boolean).join(' · ') || id,
    })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

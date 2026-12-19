import { NextResponse } from 'next/server';
import { toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { sequenceDbError, sequencesEditor, sequencesViewer } from '@/lib/sequences/api';
import { parseSequenceInput, parseStepsInput } from '@/lib/sequences/schedule';
import { isUuid } from '@/lib/teams/validate';

export const dynamic = 'force-dynamic';
type Params = { params: Promise<{ id: string }> };

/** GET: sequence, steps and per-step results. */
export async function GET(_req: Request, { params }: Params) {
  try {
    const { ctx, denied } = await sequencesViewer();
    if (denied) return denied;
    const { id } = await params;
    if (!isUuid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    const db = supabaseAdmin();
    const [{ data: seq }, { data: steps }, stats, { data: enrol }] = await Promise.all([
      db.from('sequences').select('*').eq('id', id).eq('account_id', ctx.accountId).maybeSingle(),
      db.from('sequence_steps').select('*').eq('sequence_id', id).eq('account_id', ctx.accountId).order('position'),
      ctx.supabase.rpc('sequence_step_stats', { p_sequence_id: id }),
      db.from('sequence_enrollments').select('status, stop_reason').eq('sequence_id', id).eq('account_id', ctx.accountId).limit(50000),
    ]);
    if (!seq) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    const totals = { enrolled: 0, active: 0, completed: 0, stopped: 0, reasons: {} as Record<string, number> };
    for (const e of (enrol ?? []) as { status: 'active' | 'completed' | 'stopped'; stop_reason: string | null }[]) {
      totals.enrolled += 1;
      totals[e.status] += 1;
      if (e.stop_reason) totals.reasons[e.stop_reason] = (totals.reasons[e.stop_reason] ?? 0) + 1;
    }
    return NextResponse.json({ sequence: seq, steps: steps ?? [], stats: stats.data ?? [], totals });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * PUT { sequence, steps }: save settings and messages. People already in
 * the sequence carry on from their next message number; if that number no
 * longer exists they finish.
 */
export async function PUT(request: Request, { params }: Params) {
  try {
    const { ctx, denied } = await sequencesEditor();
    if (denied) return denied;
    const { id } = await params;
    if (!isUuid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    const body = (await request.json().catch(() => ({}))) as { sequence?: unknown; steps?: unknown };
    const seq = parseSequenceInput(body.sequence);
    if (!seq.ok) return NextResponse.json({ error: seq.error }, { status: 400 });
    const steps = parseStepsInput(body.steps);
    if (!steps.ok) return NextResponse.json({ error: steps.error }, { status: 400 });
    const db = supabaseAdmin();
    const { data: updated, error } = await db
      .from('sequences')
      .update({ ...seq.value, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select('id');
    if (error) return sequenceDbError(error.message);
    if (!updated || updated.length === 0) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    // Replace steps: delete the ones past the new end, upsert the rest by position.
    await db.from('sequence_steps').delete().eq('sequence_id', id).gt('position', steps.value.length);
    const { error: stepErr } = await db
      .from('sequence_steps')
      .upsert(steps.value.map((s, i) => ({ ...s, account_id: ctx.accountId, sequence_id: id, position: i + 1 })), { onConflict: 'sequence_id,position' });
    if (stepErr) return sequenceDbError(stepErr.message);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** PATCH { status: 'active' | 'paused' }: turn on or pause. */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const { ctx, denied } = await sequencesEditor();
    if (denied) return denied;
    const { id } = await params;
    if (!isUuid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    const body = (await request.json().catch(() => ({}))) as { status?: unknown };
    if (body.status !== 'active' && body.status !== 'paused') return NextResponse.json({ error: 'Choose on or paused.' }, { status: 400 });
    const db = supabaseAdmin();
    if (body.status === 'active') {
      const { count } = await db.from('sequence_steps').select('id', { count: 'exact', head: true }).eq('sequence_id', id).eq('account_id', ctx.accountId);
      if (!count) return NextResponse.json({ error: 'Add at least one message first.' }, { status: 400 });
    }
    const { data, error } = await db.from('sequences').update({ status: body.status, updated_at: new Date().toISOString() }).eq('id', id).eq('account_id', ctx.accountId).select('id');
    if (error) return sequenceDbError(error.message);
    if (!data || data.length === 0) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** DELETE: remove the sequence (enrollments and history go with it). */
export async function DELETE(_req: Request, { params }: Params) {
  try {
    const { ctx, denied } = await sequencesEditor();
    if (denied) return denied;
    const { id } = await params;
    if (!isUuid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    const { error } = await supabaseAdmin().from('sequences').delete().eq('id', id).eq('account_id', ctx.accountId);
    if (error) return sequenceDbError(error.message);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

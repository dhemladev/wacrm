import { NextResponse } from 'next/server';
import { toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { sequenceDbError, sequencesEditor, sequencesViewer } from '@/lib/sequences/api';
import { parseSequenceInput, parseStepsInput } from '@/lib/sequences/schedule';

export const dynamic = 'force-dynamic';

/** GET: the workspace's sequences with enrollment counts. */
export async function GET() {
  try {
    const { ctx, denied } = await sequencesViewer();
    if (denied) return denied;
    const db = supabaseAdmin();
    const [{ data: seqs }, { data: steps }, { data: enrol }] = await Promise.all([
      db.from('sequences').select('id, name, description, status, auto_enrol, updated_at, created_at').eq('account_id', ctx.accountId).order('created_at', { ascending: false }),
      db.from('sequence_steps').select('sequence_id').eq('account_id', ctx.accountId),
      db.from('sequence_enrollments').select('sequence_id, status').eq('account_id', ctx.accountId).limit(50000),
    ]);
    const stepCount = new Map<string, number>();
    for (const s of (steps ?? []) as { sequence_id: string }[]) stepCount.set(s.sequence_id, (stepCount.get(s.sequence_id) ?? 0) + 1);
    const counts = new Map<string, { active: number; completed: number; stopped: number }>();
    for (const e of (enrol ?? []) as { sequence_id: string; status: 'active' | 'completed' | 'stopped' }[]) {
      const c = counts.get(e.sequence_id) ?? { active: 0, completed: 0, stopped: 0 };
      c[e.status] += 1;
      counts.set(e.sequence_id, c);
    }
    return NextResponse.json({
      sequences: ((seqs ?? []) as { id: string }[]).map((s) => ({ ...s, steps: stepCount.get(s.id) ?? 0, ...(counts.get(s.id) ?? { active: 0, completed: 0, stopped: 0 }) })),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** POST { sequence, steps }: create (starts as a draft). */
export async function POST(request: Request) {
  try {
    const { ctx, denied } = await sequencesEditor();
    if (denied) return denied;
    const body = (await request.json().catch(() => ({}))) as { sequence?: unknown; steps?: unknown };
    const seq = parseSequenceInput(body.sequence);
    if (!seq.ok) return NextResponse.json({ error: seq.error }, { status: 400 });
    const steps = parseStepsInput(body.steps);
    if (!steps.ok) return NextResponse.json({ error: steps.error }, { status: 400 });
    const db = supabaseAdmin();
    const { data, error } = await db.from('sequences').insert({ ...seq.value, account_id: ctx.accountId, created_by: ctx.userId, status: 'draft' }).select('id').single();
    if (error || !data) return sequenceDbError(error?.message);
    const id = (data as { id: string }).id;
    const { error: stepErr } = await db.from('sequence_steps').insert(steps.value.map((s, i) => ({ ...s, account_id: ctx.accountId, sequence_id: id, position: i + 1 })));
    if (stepErr) {
      await db.from('sequences').delete().eq('id', id);
      return sequenceDbError(stepErr.message);
    }
    return NextResponse.json({ id });
  } catch (err) {
    return toErrorResponse(err);
  }
}

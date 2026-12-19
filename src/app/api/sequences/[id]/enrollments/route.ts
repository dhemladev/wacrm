import { NextResponse } from 'next/server';
import { toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { sequencesEditor, sequencesViewer } from '@/lib/sequences/api';
import { stopEnrollments } from '@/lib/sequences/run';
import { isUuid } from '@/lib/teams/validate';

export const dynamic = 'force-dynamic';
type Params = { params: Promise<{ id: string }> };

/** GET ?status=active|completed|stopped: the latest 200 people in the sequence. */
export async function GET(request: Request, { params }: Params) {
  try {
    const { ctx, denied } = await sequencesViewer();
    if (denied) return denied;
    const { id } = await params;
    if (!isUuid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    const status = new URL(request.url).searchParams.get('status');
    // RLS client: agents limited to their own chats still see the list,
    // but contact names come through their normal contact access.
    let q = ctx.supabase
      .from('sequence_enrollments')
      .select('id, contact_id, status, next_position, next_run_at, stop_reason, enrolled_at, last_sent_at, finished_at, source, contact:contacts_safe(name, phone)')
      .eq('sequence_id', id)
      .eq('account_id', ctx.accountId)
      .order('enrolled_at', { ascending: false })
      .limit(200);
    if (status === 'active' || status === 'completed' || status === 'stopped') q = q.eq('status', status);
    const { data, error } = await q;
    if (error) return NextResponse.json({ error: 'Could not load.' }, { status: 500 });
    return NextResponse.json({ enrollments: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** POST { enrollment_id }: stop one person. */
export async function POST(request: Request, { params }: Params) {
  try {
    const { ctx, denied } = await sequencesEditor();
    if (denied) return denied;
    const { id } = await params;
    const body = (await request.json().catch(() => ({}))) as { enrollment_id?: unknown };
    if (!isUuid(id) || typeof body.enrollment_id !== 'string' || !isUuid(body.enrollment_id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    const n = await stopEnrollments(supabaseAdmin(), { accountId: ctx.accountId, reason: 'manual', enrollmentId: body.enrollment_id, sequenceId: id });
    return NextResponse.json({ stopped: n });
  } catch (err) {
    return toErrorResponse(err);
  }
}

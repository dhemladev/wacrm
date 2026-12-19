import { NextResponse } from 'next/server';
import { toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { sequenceErrorResponse, sequencesEditor } from '@/lib/sequences/api';
import { enrolContacts, segmentContactIds } from '@/lib/sequences/run';
import { isUuid } from '@/lib/teams/validate';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/** POST { contact_ids } or { segment_id }: add contacts to the sequence. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { ctx, denied } = await sequencesEditor();
    if (denied) return denied;
    const { id } = await params;
    if (!isUuid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 });
    const body = (await request.json().catch(() => ({}))) as { contact_ids?: unknown; segment_id?: unknown };
    const db = supabaseAdmin();
    try {
      let ids: string[];
      let source: 'manual' | 'segment' = 'manual';
      if (typeof body.segment_id === 'string' && isUuid(body.segment_id)) {
        ids = await segmentContactIds(db, ctx.accountId, body.segment_id);
        source = 'segment';
      } else if (Array.isArray(body.contact_ids)) {
        ids = body.contact_ids.filter((x): x is string => typeof x === 'string' && isUuid(x));
      } else {
        return NextResponse.json({ error: 'Choose contacts or a segment.' }, { status: 400 });
      }
      const result = await enrolContacts(db, { accountId: ctx.accountId, sequenceId: id, contactIds: ids, source, userId: ctx.userId });
      return NextResponse.json(result);
    } catch (err) {
      const r = sequenceErrorResponse(err);
      if (r) return r;
      throw err;
    }
  } catch (err) {
    return toErrorResponse(err);
  }
}

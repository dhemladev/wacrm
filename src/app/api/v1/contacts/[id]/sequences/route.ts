// ============================================================
// Telesure R7: drip sequences through the public API.
// POST   /api/v1/contacts/{id}/sequences  { "sequence_id": "..." }  add the contact
// DELETE /api/v1/contacts/{id}/sequences?sequence_id=...            stop (all when omitted)
// Scope: contacts:write. Opted-out contacts are never added.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { getContactById } from '@/lib/api/v1/contacts';
import { accountHasFeature } from '@/lib/platform/features';
import { enrolContacts, SequenceError, stopEnrollments } from '@/lib/sequences/run';
import { isUuid } from '@/lib/teams/validate';

type Params = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Params) {
  try {
    const ctx = await requireApiKey(request, 'contacts:write');
    if (!(await accountHasFeature(ctx.accountId, 'sequences'))) return fail('forbidden', 'Drip sequences are not included in this plan', 403);
    const { id } = await params;
    const contact = await getContactById(ctx.supabase, ctx.accountId, id);
    if (!contact) return fail('not_found', 'Contact not found', 404);
    const body = (await request.json().catch(() => null)) as { sequence_id?: unknown } | null;
    const sequenceId = body?.sequence_id;
    if (typeof sequenceId !== 'string' || !isUuid(sequenceId)) return fail('bad_request', 'sequence_id is required', 400);
    try {
      const r = await enrolContacts(ctx.supabase, { accountId: ctx.accountId, sequenceId, contactIds: [id], source: 'api' });
      const status = r.enrolled ? 'enrolled' : r.optedOut ? 'opted_out' : r.alreadyIn ? 'already_enrolled' : 'not_found';
      return ok({ status }, r.enrolled ? 201 : 200);
    } catch (err) {
      if (err instanceof SequenceError) return fail(err.status === 404 ? 'not_found' : 'bad_request', err.message, err.status);
      throw err;
    }
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

export async function DELETE(request: Request, { params }: Params) {
  try {
    const ctx = await requireApiKey(request, 'contacts:write');
    const { id } = await params;
    const contact = await getContactById(ctx.supabase, ctx.accountId, id);
    if (!contact) return fail('not_found', 'Contact not found', 404);
    const sequenceId = new URL(request.url).searchParams.get('sequence_id');
    if (sequenceId && !isUuid(sequenceId)) return fail('bad_request', 'sequence_id is not valid', 400);
    const stopped = await stopEnrollments(ctx.supabase, { accountId: ctx.accountId, reason: 'automation', contactId: id, sequenceId: sequenceId ?? undefined });
    return ok({ stopped });
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

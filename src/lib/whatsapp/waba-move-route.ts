// Shared handler for the owner and Telesure-admin "move WABA" routes.
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { checkMove, MoveError, parseMoveInput, runMove } from '@/lib/whatsapp/waba-move';

/** Current numbers and recent moves, for the move screen. */
export async function moveOverview(accountId: string): Promise<NextResponse> {
  const db = supabaseAdmin();
  const [{ data: numbers }, { data: moves }] = await Promise.all([
    db
      .from('whatsapp_config')
      .select('id, label, display_phone, phone_number_id, waba_id, is_default')
      .eq('account_id', accountId)
      .order('is_default', { ascending: false })
      .order('created_at', { ascending: true }),
    db
      .from('whatsapp_moves')
      .select('id, old_waba_id, new_waba_id, templates, created_at')
      .eq('account_id', accountId)
      .order('created_at', { ascending: false })
      .limit(5),
  ]);
  return NextResponse.json({ numbers: numbers ?? [], moves: moves ?? [] });
}

export async function handleMoveRequest(request: Request, accountId: string, actorId: string | null): Promise<NextResponse> {
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const input = parseMoveInput(body);
    const db = supabaseAdmin();
    if (body?.mode === 'run') {
      if (body.confirm !== true) throw new MoveError('Confirm the move first.');
      const result = await runMove(db, accountId, actorId, input);
      return NextResponse.json({ ok: true, ...result });
    }
    const check = await checkMove(db, accountId, input);
    return NextResponse.json({ ok: true, check });
  } catch (err) {
    if (err instanceof MoveError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('[waba-move]', err);
    return NextResponse.json({ error: 'Something went wrong. Nothing was switched.' }, { status: 500 });
  }
}

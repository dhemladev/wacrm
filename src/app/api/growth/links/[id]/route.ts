import { NextResponse } from 'next/server';
import { toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { accountHasFeature } from '@/lib/platform/features';
import { checkLinkRefs, growthEditor, WIDGET_NOT_IN_PLAN } from '@/lib/growth/api';
import { parseLinkInput } from '@/lib/growth/links';

export const dynamic = 'force-dynamic';

/** PUT: change a link or widget (its code and kind stay the same). */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { ctx, denied } = await growthEditor();
    if (denied) return denied;
    const db = supabaseAdmin();
    const { data: existing } = await db.from('wa_links').select('id, kind').eq('id', id).eq('account_id', ctx.accountId).maybeSingle();
    if (!existing) return NextResponse.json({ error: 'Link not found.' }, { status: 404 });
    const kind = (existing as { kind: 'link' | 'widget' }).kind;
    const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const parsed = parseLinkInput({ ...(raw ?? {}), kind });
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const v = parsed.value;
    if (kind === 'widget' && !(await accountHasFeature(ctx.accountId, 'website_widget'))) return NextResponse.json({ error: WIDGET_NOT_IN_PLAN }, { status: 403 });
    const bad = await checkLinkRefs(ctx, db, v);
    if (bad) return NextResponse.json({ error: bad }, { status: 400 });
    const { error } = await db
      .from('wa_links')
      .update({ ...v, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('account_id', ctx.accountId);
    if (error) {
      console.error('[growth] update link failed:', error.message);
      return NextResponse.json({ error: 'Could not save the link.' }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** DELETE: remove a link (old QR codes stop working; chats keep no source). */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { ctx, denied } = await growthEditor();
    if (denied) return denied;
    const { error } = await supabaseAdmin().from('wa_links').delete().eq('id', id).eq('account_id', ctx.accountId);
    if (error) return NextResponse.json({ error: 'Could not delete the link.' }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

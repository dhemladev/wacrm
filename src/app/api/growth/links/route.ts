import { NextResponse } from 'next/server';
import { toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { accountHasFeature } from '@/lib/platform/features';
import { checkLinkRefs, growthEditor, growthViewer, WIDGET_NOT_IN_PLAN } from '@/lib/growth/api';
import { generateWaCode, linkAddress, parseLinkInput } from '@/lib/growth/links';

export const dynamic = 'force-dynamic';

/** GET ?days=30: links and widgets with clicks, chats and new contacts in the period. */
export async function GET(request: Request) {
  try {
    const { ctx, denied } = await growthViewer();
    if (denied) return denied;
    const url = new URL(request.url);
    const days = Math.min(365, Math.max(1, Number(url.searchParams.get('days')) || 30));
    const to = new Date();
    const from = new Date(to.getTime() - days * 86_400_000);
    const [{ data: links, error }, { data: stats }, widgetAllowed] = await Promise.all([
      ctx.supabase.from('wa_links').select('*').eq('account_id', ctx.accountId).order('created_at', { ascending: false }),
      ctx.supabase.rpc('wa_link_stats', { p_from: from.toISOString(), p_to: to.toISOString() }),
      accountHasFeature(ctx.accountId, 'website_widget'),
    ]);
    if (error) throw error;
    const byId = new Map(((stats ?? []) as { link_id: string; clicks: number; chats: number; contacts: number }[]).map((s) => [s.link_id, s]));
    const origin = url.origin;
    return NextResponse.json({
      widgetAllowed,
      links: ((links ?? []) as { id: string; code: string }[]).map((l) => ({
        ...l,
        address: linkAddress(l.code, origin),
        period: { clicks: Number(byId.get(l.id)?.clicks ?? 0), chats: Number(byId.get(l.id)?.chats ?? 0), contacts: Number(byId.get(l.id)?.contacts ?? 0) },
      })),
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** POST: create a link or widget. */
export async function POST(request: Request) {
  try {
    const { ctx, denied } = await growthEditor();
    if (denied) return denied;
    const parsed = parseLinkInput(await request.json().catch(() => null));
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const v = parsed.value;
    if (v.kind === 'widget' && !(await accountHasFeature(ctx.accountId, 'website_widget'))) return NextResponse.json({ error: WIDGET_NOT_IN_PLAN }, { status: 403 });
    const db = supabaseAdmin();
    const bad = await checkLinkRefs(ctx, db, v);
    if (bad) return NextResponse.json({ error: bad }, { status: 400 });
    const { count } = await db.from('wa_links').select('id', { count: 'exact', head: true }).eq('account_id', ctx.accountId);
    if ((count ?? 0) >= 200) return NextResponse.json({ error: 'You can have up to 200 links and widgets. Delete some first.' }, { status: 400 });
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data, error } = await db
        .from('wa_links')
        .insert({ ...v, account_id: ctx.accountId, code: generateWaCode(), created_by: ctx.userId })
        .select('id, code')
        .single();
      if (!error) return NextResponse.json({ id: (data as { id: string }).id, code: (data as { code: string }).code }, { status: 201 });
      if (!/duplicate key|unique/i.test(error.message)) {
        console.error('[growth] create link failed:', error.message);
        return NextResponse.json({ error: 'Could not save the link.' }, { status: 500 });
      }
    }
    return NextResponse.json({ error: 'Could not save the link. Try again.' }, { status: 500 });
  } catch (err) {
    return toErrorResponse(err);
  }
}

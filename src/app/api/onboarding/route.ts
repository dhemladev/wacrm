import { NextResponse } from 'next/server';
import { getCurrentAccount, requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { loadOnboardingFacts, onboardingSteps, showOnboarding } from '@/lib/platform/trials';
import { hasMinRole } from '@/lib/auth/roles';

export const dynamic = 'force-dynamic';

/** Telesure R7: the getting-started checklist (owners and admins). */
export async function GET() {
  try {
    const { accountId, role } = await getCurrentAccount();
    if (!hasMinRole(role, 'admin')) return NextResponse.json({ show: false, steps: [] });
    const facts = await loadOnboardingFacts(supabaseAdmin(), accountId);
    return NextResponse.json({ show: showOnboarding(facts), steps: onboardingSteps(facts), status: facts.status });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** POST { dismiss: true }: hide the card for the whole workspace. */
export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('admin');
    const body = (await request.json().catch(() => ({}))) as { dismiss?: unknown };
    if (body.dismiss !== true) return NextResponse.json({ error: 'Nothing to do.' }, { status: 400 });
    await supabaseAdmin().from('accounts').update({ onboarding_dismissed_at: new Date().toISOString() }).eq('id', accountId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

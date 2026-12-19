import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { adminErrorResponse, readJson } from '@/lib/platform/admin-route';
import { supabaseAdmin } from '@/lib/automations/admin-client';

/**
 * Telesure R7: dashboard alert settings.
 * PATCH { daily_alert?: boolean }        your own 09:00 push
 *       { low_wallet_rupees?: number }   shared low-wallet threshold
 */
export async function PATCH(request: Request) {
  try {
    const admin = await requirePlatformAdmin();
    const body = await readJson(request);
    const db = supabaseAdmin();
    if (typeof body.daily_alert === 'boolean') {
      const { error } = await db.from('platform_admins').update({ daily_alert: body.daily_alert }).eq('user_id', admin.userId);
      if (error) return NextResponse.json({ error: 'Could not save.' }, { status: 500 });
    }
    if (body.low_wallet_rupees !== undefined) {
      const rupees = Number(body.low_wallet_rupees);
      if (!Number.isFinite(rupees) || rupees < 0 || rupees > 10_000_000) {
        return NextResponse.json({ error: 'Enter an amount between ₹0 and ₹1,00,00,000.' }, { status: 400 });
      }
      const { error } = await db.from('platform_settings').update({ low_wallet_paise: Math.round(rupees * 100), updated_at: new Date().toISOString() }).eq('id', 1);
      if (error) return NextResponse.json({ error: 'Could not save.' }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return adminErrorResponse(err);
  }
}

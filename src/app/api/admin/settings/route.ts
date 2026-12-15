import { NextResponse } from 'next/server';
import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { issueMissingInvoices, saveCompanySettings } from '@/lib/platform/admin-data';
import { adminErrorResponse, readJson } from '@/lib/platform/admin-route';
import { parseCompanySettings } from '@/lib/platform/gst';

/** Save Telesure's invoice details, then invoice any paid orders that lack one. */
export async function PUT(request: Request) {
  try {
    await requirePlatformAdmin();
    const parsed = parseCompanySettings(await readJson(request));
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    await saveCompanySettings(parsed.value);
    const issued = await issueMissingInvoices();
    return NextResponse.json({ ok: true, issued });
  } catch (err) {
    return adminErrorResponse(err);
  }
}

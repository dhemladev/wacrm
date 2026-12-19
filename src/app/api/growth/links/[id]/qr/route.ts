import { NextResponse } from 'next/server';
import QRCode from 'qrcode';
import { toErrorResponse } from '@/lib/auth/account';
import { growthViewer } from '@/lib/growth/api';
import { linkAddress } from '@/lib/growth/links';

export const dynamic = 'force-dynamic';

/** GET ?format=png|svg[&download=1]: the link's QR code. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { ctx, denied } = await growthViewer();
    if (denied) return denied;
    const { data } = await ctx.supabase.from('wa_links').select('code, name').eq('id', id).eq('account_id', ctx.accountId).maybeSingle();
    if (!data) return NextResponse.json({ error: 'Link not found.' }, { status: 404 });
    const link = data as { code: string; name: string };
    const url = new URL(request.url);
    const address = linkAddress(link.code, url.origin);
    const svg = url.searchParams.get('format') === 'svg';
    const file = `${link.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'whatsapp'}-qr.${svg ? 'svg' : 'png'}`;
    const headers: Record<string, string> = { 'Cache-Control': 'private, max-age=300' };
    if (url.searchParams.get('download') === '1') headers['Content-Disposition'] = `attachment; filename="${file}"`;
    if (svg) {
      const body = await QRCode.toString(address, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
      return new NextResponse(body, { headers: { ...headers, 'Content-Type': 'image/svg+xml' } });
    }
    const png = await QRCode.toBuffer(address, { type: 'png', width: 1024, margin: 2, errorCorrectionLevel: 'M' });
    return new NextResponse(new Uint8Array(png), { headers: { ...headers, 'Content-Type': 'image/png' } });
  } catch (err) {
    return toErrorResponse(err);
  }
}

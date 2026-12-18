import { requirePlatformAdmin } from '@/lib/platform/admin-auth';
import { adminErrorResponse } from '@/lib/platform/admin-route';
import { handleMoveRequest, moveOverview } from '@/lib/whatsapp/waba-move-route';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

type Params = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Params) {
  try {
    await requirePlatformAdmin();
    const { id } = await params;
    return await moveOverview(id);
  } catch (err) {
    return adminErrorResponse(err);
  }
}

/** POST /api/admin/clients/:id/whatsapp-move  (Telesure admin): same body as /api/whatsapp/move. */
export async function POST(request: Request, { params }: Params) {
  try {
    const admin = await requirePlatformAdmin();
    const { id } = await params;
    return await handleMoveRequest(request, id, admin.userId);
  } catch (err) {
    return adminErrorResponse(err);
  }
}

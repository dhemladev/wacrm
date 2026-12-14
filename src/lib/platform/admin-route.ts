// Shared plumbing for /api/admin routes (server-only).

import { NextResponse } from 'next/server';
import { toErrorResponse } from '@/lib/auth/account';
import { AdminDataError } from './admin-data';

/** Map any error from an admin route to a JSON response. */
export function adminErrorResponse(err: unknown): NextResponse {
  if (err instanceof AdminDataError) {
    if (err.status >= 500) console.error('[admin]', err.message);
    return NextResponse.json(
      { error: err.status >= 500 ? 'Something went wrong. Check the server logs.' : err.message },
      { status: err.status },
    );
  }
  return toErrorResponse(err);
}

/** Origin for links sent to users: the configured site URL, else the request's. */
export function publicOrigin(request: Request): string {
  const configured = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (configured && /^https?:\/\//.test(configured)) return configured.replace(/\/+$/, '');
  return new URL(request.url).origin;
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null);
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
}

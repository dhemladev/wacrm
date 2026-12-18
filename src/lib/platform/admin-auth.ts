// Server-only: uses the service-role client. Never import from a client component.
import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { ForbiddenError, UnauthorizedError } from '@/lib/auth/account';

export interface PlatformAdmin {
  userId: string;
  email: string;
}

/**
 * The signed-in Telesure staff member, or null when the caller isn't
 * signed in or isn't in platform_admins. The membership check uses the
 * service-role client because platform tables have no client grants.
 */
export async function getPlatformAdmin(): Promise<PlatformAdmin | null> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  // Telesure R5: Telesure staff must always use two-factor login.
  const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel !== 'aal2') return null;

  const { data, error } = await supabaseAdmin()
    .from('platform_admins')
    .select('user_id, email')
    .eq('user_id', user.id)
    .maybeSingle();
  if (error) {
    console.error('[platform-admin] lookup failed:', error.message);
    return null;
  }
  return data ? { userId: data.user_id, email: data.email } : null;
}

/** For /api/admin routes: throws 401 / 403 the same way requireRole does. */
export async function requirePlatformAdmin(): Promise<PlatformAdmin> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new UnauthorizedError();
  const admin = await getPlatformAdmin();
  if (!admin) throw new ForbiddenError('Telesure admin access required');
  return admin;
}

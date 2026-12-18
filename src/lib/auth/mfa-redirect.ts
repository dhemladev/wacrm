// Telesure R5: where a signed-in user must go before a protected page
// (2FA code entry, or 2FA setup when it is required). Edge-safe.

type MfaClient = {
  auth: { mfa?: { getAuthenticatorAssuranceLevel?: () => Promise<{ data: { currentLevel: string | null; nextLevel: string | null } | null }> } }
  rpc: (fn: string) => PromiseLike<{ data: unknown }>
}

/** Where a signed-in user must go before this page, or null. */
export async function mfaRedirectFor(
  supabase: unknown,
  path: string,
): Promise<{ pathname: string; search: string } | null> {
  const client = supabase as MfaClient
  const getAal = client.auth?.mfa?.getAuthenticatorAssuranceLevel
  if (!getAal) return null
  const { data: aal } = await getAal.call(client.auth.mfa)
  if (!aal || aal.currentLevel === 'aal2') return null
  if (aal.nextLevel === 'aal2') {
    return { pathname: '/login/verify', search: `?next=${encodeURIComponent(path)}` }
  }
  // No factor yet. Setting it up happens on Settings → Login & security.
  if (path.startsWith('/settings')) return null
  const { data } = await client.rpc('my_mfa_status')
  const status = (data ?? {}) as { account_requires?: boolean; platform_admin?: boolean }
  if (status.account_requires || (path.startsWith('/admin') && status.platform_admin)) {
    return { pathname: '/settings', search: '?section=security&setup2fa=1' }
  }
  return null
}

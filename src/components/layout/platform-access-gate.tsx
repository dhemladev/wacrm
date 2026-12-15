'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { BrandMark } from '@/components/brand-mark';
import { Button } from '@/components/ui/button';
import { canUseAccount, type AccountAccess } from '@/lib/platform/access';

const AccessContext = createContext<AccountAccess | null>(null);

/** The signed-in account's plan, status and features (null while loading). */
export function useAccountAccess(): AccountAccess | null {
  return useContext(AccessContext);
}

const NOTICE: Record<string, { title: string; body: string }> = {
  pending: {
    title: 'Your account is awaiting activation',
    body: 'Telesure will activate your WhatsApp panel once your plan is set up. If you have already spoken to our team, this usually happens within one business day.',
  },
  suspended: {
    title: 'Your account is suspended',
    body: 'Access to the panel and sending is paused. Please contact Telesure to reactivate your account.',
  },
  cancelled: {
    title: 'Your account is closed',
    body: 'This account has been cancelled. Contact Telesure if you would like to reopen it.',
  },
  expired: {
    title: 'Your plan has expired',
    body: 'Your subscription period has ended. Renew to continue using the panel and sending messages.',
  },
};

/**
 * Loads the account's access state once and either renders the app or
 * a full-page notice for accounts that may not use it. The server
 * enforces the same rule for sending (see lib/platform/send-gate.ts),
 * so this is the user-facing half, not the security boundary.
 */
export function PlatformAccessGate({ children }: { children: React.ReactNode }) {
  const { user, signOut } = useAuth();
  const pathname = usePathname();
  const [access, setAccess] = useState<AccountAccess | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    createClient()
      .rpc('my_account_access')
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error || !data) {
          console.error('[platform] access lookup failed:', error?.message);
          setFailed(true);
          return;
        }
        setAccess(data as AccountAccess);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  if (failed) {
    // Don't lock people out of the UI on a lookup glitch; sending is
    // still gated server-side.
    return <>{children}</>;
  }
  if (!access) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }
  // An expired plan can still open Billing to renew itself.
  const renewing = access.status === 'expired' && (pathname === '/billing' || pathname.startsWith('/billing/'));
  if (canUseAccount(access.status) || renewing) {
    return <AccessContext.Provider value={access}>{children}</AccessContext.Provider>;
  }

  const notice = NOTICE[access.status] ?? NOTICE.pending;
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-md space-y-5 rounded-xl border border-border bg-card p-6 text-center">
        <BrandMark size={48} className="mx-auto rounded-xl" />
        <div className="space-y-2">
          <h1 className="text-lg font-semibold text-foreground">{notice.title}</h1>
          <p className="text-sm text-muted-foreground">{notice.body}</p>
        </div>
        <p className="text-sm text-muted-foreground">
          Telesure support:{' '}
          <a href="https://telesure.in" className="text-primary hover:underline" target="_blank" rel="noreferrer">
            telesure.in
          </a>
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {access.status === 'expired' && (
            <Link href="/billing" className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">
              Renew now
            </Link>
          )}
          {access.is_platform_admin && (
            <Link href="/admin" className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">
              Open admin panel
            </Link>
          )}
          <Button variant="outline" onClick={() => void signOut()}>
            Sign out
          </Button>
        </div>
      </div>
    </div>
  );
}

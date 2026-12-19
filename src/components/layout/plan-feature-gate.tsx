'use client';

import { usePathname } from 'next/navigation';
import { Lock } from 'lucide-react';
import { hasFeature } from '@/lib/platform/access';
import { useAccountAccess } from './platform-access-gate';

/** Dashboard sections that need a plan feature. */
export const ROUTE_FEATURES: { prefix: string; feature: string; label: string }[] = [
  { prefix: '/broadcasts', feature: 'broadcasts', label: 'Broadcasts' },
  { prefix: '/automations', feature: 'automations', label: 'Automations' },
  { prefix: '/flows', feature: 'flows', label: 'Chatbot flows' },
  { prefix: '/forms', feature: 'whatsapp_forms', label: 'WhatsApp Forms' },
  { prefix: '/agents', feature: 'ai', label: 'The AI agent' },
  { prefix: '/reports', feature: 'reports', label: 'Reports' },
  { prefix: '/sequences', feature: 'sequences', label: 'Drip sequences' },
  { prefix: '/growth', feature: 'growth_tools', label: 'WhatsApp links & QR codes' },
];

export function featureForPath(pathname: string) {
  return ROUTE_FEATURES.find((r) => pathname === r.prefix || pathname.startsWith(`${r.prefix}/`)) ?? null;
}

/**
 * Shows an upgrade notice instead of a section the plan doesn't include.
 * The database and server enforce the same rule; this is the friendly
 * front of it.
 */
export function PlanFeatureGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const access = useAccountAccess();
  const route = featureForPath(pathname);
  if (!route || !access || hasFeature(access, route.feature)) return <>{children}</>;

  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="max-w-md space-y-3 rounded-xl border border-border bg-card p-6 text-center">
        <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-primary/10">
          <Lock className="h-5 w-5 text-primary" />
        </div>
        <h1 className="text-lg font-semibold text-foreground">{route.label} is not in your plan</h1>
        <p className="text-sm text-muted-foreground">
          You&apos;re on the {access.plan_name ?? 'current'} plan. Contact Telesure to upgrade and unlock{' '}
          {route.label.toLowerCase()}.
        </p>
        <a
          href="https://telesure.in"
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
        >
          Contact Telesure
        </a>
      </div>
    </div>
  );
}

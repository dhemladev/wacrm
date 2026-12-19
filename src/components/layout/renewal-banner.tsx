'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAccountAccess } from './platform-access-gate';

const WARN_DAYS = 7;
const DAY_MS = 24 * 3600 * 1000;

function fmt(iso: string) {
  return new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium' });
}

/**
 * Plan renewal reminder above every page: from 7 days before the end
 * date (amber) and during the 3-day grace period (red). Trials show for
 * their whole length (neutral, amber in the last 3 days) with a link to
 * choose a plan.
 */
export function RenewalBanner() {
  const access = useAccountAccess();
  const pathname = usePathname();
  // Read the clock once per mount, not on every render (React purity).
  const [now] = useState(() => Date.now());
  if (!access?.period_end) return null;
  const end = new Date(access.period_end).getTime();
  const daysLeft = Math.ceil((end - now) / DAY_MS);

  let text: string | null = null;
  let urgent = false;
  let calm = false;
  const trial = access.status === 'trialing';
  if (access.status === 'past_due') {
    urgent = true;
    text = `Your plan ended on ${fmt(access.period_end)}. Renew before ${
      access.grace_until ? fmt(access.grace_until) : 'the grace period ends'
    } to avoid interruption.`;
  } else if (trial) {
    calm = daysLeft > 3;
    text = `Free trial: ${daysLeft <= 0 ? 'ends today' : daysLeft === 1 ? 'ends tomorrow' : `${daysLeft} days left`} (until ${fmt(access.period_end)}).`;
  } else if (access.status === 'active' && daysLeft <= WARN_DAYS) {
    text = `Your plan renews on ${fmt(access.period_end)} (${daysLeft <= 1 ? 'tomorrow' : `in ${daysLeft} days`}).`;
  }
  if (!text) return null;

  return (
    <div
      role="status"
      className={`mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5 text-sm ${
        urgent
          ? 'border-red-500/30 bg-red-500/10 text-red-300'
          : calm
            ? 'border-border bg-muted/50 text-foreground'
            : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
      }`}
    >
      <span>{text}</span>
      {!pathname.startsWith('/billing') && (
        <Link href="/billing" className="font-medium underline underline-offset-2">
          {trial ? 'Choose a plan' : 'Renew now'}
        </Link>
      )}
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { formatInrPaise } from '@/lib/platform/money';

/** Below this, wallet clients see a low-balance warning (₹200). */
const LOW_BALANCE_PAISE = 20_000;

/**
 * Above every page for wallet-billed accounts: a warning when the
 * balance is low and a stronger one once template sending is paused.
 * Renders nothing for clients on their own Meta billing.
 */
export function WalletBanner() {
  const [state, setState] = useState<{
    billing_mode: string;
    balance_paise: number;
    can_send_templates: boolean;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      createClient()
        .rpc('my_wallet_state')
        .then(({ data }) => {
          if (!cancelled && data) setState(data);
        });
    load();
    // Balances move as messages are delivered; refresh every 2 minutes.
    const id = setInterval(load, 120_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  if (!state || state.billing_mode !== 'wallet') return null;
  const balance = Number(state.balance_paise);
  if (state.can_send_templates && balance >= LOW_BALANCE_PAISE) return null;

  const blocked = !state.can_send_templates;
  return (
    <div
      role="status"
      className={`mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-2.5 text-sm ${
        blocked ? 'border-red-500/30 bg-red-500/10 text-red-300' : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
      }`}
    >
      <span>
        {blocked
          ? `Wallet empty (${formatInrPaise(balance)}). Broadcasts and template messages are paused; replies still work.`
          : `Wallet balance is low: ${formatInrPaise(balance)}. Broadcasts pause when it runs out.`}
      </span>
      <Link href="/billing" className="font-medium underline underline-offset-2">
        View billing
      </Link>
    </div>
  );
}

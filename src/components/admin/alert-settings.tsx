'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

/** Telesure R7: my 09:00 push + the low-wallet threshold. */
export function AlertSettings({ dailyAlert, lowWalletRupees }: { dailyAlert: boolean; lowWalletRupees: number }) {
  const router = useRouter();
  const [daily, setDaily] = useState(dailyAlert);
  const [amount, setAmount] = useState(String(lowWalletRupees));
  const [msg, setMsg] = useState<string | null>(null);

  async function save(body: Record<string, unknown>) {
    setMsg(null);
    const res = await fetch('/api/admin/alerts', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) setMsg(data.error ?? 'Could not save.');
    else {
      setMsg('Saved.');
      router.refresh();
    }
  }

  return (
    <div className="space-y-3 text-sm">
      <label className="flex items-center justify-between gap-3">
        <span>
          <span className="text-foreground">Daily push at 9:00 am</span>
          <span className="block text-xs text-muted-foreground">To you, when new clients need attention. Allow notifications in your WACRM profile first.</span>
        </span>
        <Switch
          checked={daily}
          onCheckedChange={(v) => {
            setDaily(v);
            void save({ daily_alert: v });
          }}
        />
      </label>
      <div className="flex flex-wrap items-end gap-2">
        <label className="space-y-1">
          <span className="block text-xs text-muted-foreground">Low wallet below (₹)</span>
          <Input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))} inputMode="numeric" className="w-32" />
        </label>
        <Button size="sm" variant="outline" onClick={() => void save({ low_wallet_rupees: Number(amount || 0) })}>
          Save
        </Button>
      </div>
      {msg && <p className="text-xs text-muted-foreground">{msg}</p>}
    </div>
  );
}

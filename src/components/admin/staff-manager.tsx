'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function StaffManager({
  staff,
  currentUserId,
}: {
  staff: { user_id: string; email: string; created_at: string }[];
  currentUserId: string;
}) {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function call(method: 'POST' | 'DELETE', body: Record<string, string>) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/staff', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? `Request failed (${res.status})`);
        return false;
      }
      router.refresh();
      return true;
    } catch {
      setError('Network error. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {staff.map((s) => (
          <li key={s.user_id} className="flex items-center justify-between px-4 py-3 text-sm">
            <span className="text-foreground">
              {s.email}
              {s.user_id === currentUserId && <span className="ml-2 text-xs text-muted-foreground">(you)</span>}
            </span>
            {s.user_id !== currentUserId && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(`Remove admin access for ${s.email}?`)) void call('DELETE', { user_id: s.user_id });
                }}
              >
                Remove
              </Button>
            )}
          </li>
        ))}
      </ul>

      <form
        className="flex flex-col gap-2 sm:flex-row"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await call('POST', { email })) setEmail('');
        }}
      >
        <Input
          type="email"
          placeholder="staff@telesure.in"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="bg-muted sm:max-w-sm"
          aria-label="Staff email"
          required
        />
        <Button type="submit" disabled={busy}>
          Add staff
        </Button>
      </form>
      {error && <p className="text-sm text-red-400">{error}</p>}
    </div>
  );
}

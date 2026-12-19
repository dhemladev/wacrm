'use client';

import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

const inr = (paise: number) => `₹${Math.round(paise / 100).toLocaleString('en-IN')}`;
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', timeZone: 'UTC' });

/** Money collected per month (plans and wallet recharges, before GST). */
export function CollectedChart({ data }: { data: { month: string; plansPaise: number; walletPaise: number }[] }) {
  return (
    <div className="h-56">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data.map((d) => ({ ...d, label: monthLabel(d.month) }))}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }} axisLine={false} tickLine={false} />
          <YAxis tickFormatter={(v: number) => inr(v)} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} axisLine={false} tickLine={false} width={70} />
          <Tooltip
            formatter={(v, name) => [inr(Number(v)), name === 'plansPaise' ? 'Plans' : 'Wallet recharges']}
            contentStyle={{ background: 'var(--popover)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }}
          />
          <Bar dataKey="plansPaise" stackId="a" fill="var(--primary)" radius={[0, 0, 0, 0]} />
          <Bar dataKey="walletPaise" stackId="a" fill="color-mix(in oklab, var(--primary) 45%, transparent)" radius={[4, 4, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** MRR per day from the daily snapshots. */
export function MrrTrend({ data }: { data: { day: string; mrrPaise: number; clients: number }[] }) {
  if (data.length < 2) {
    return <p className="py-10 text-center text-sm text-muted-foreground">The trend fills in day by day from today.</p>;
  }
  return (
    <div className="h-56">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
          <XAxis dataKey="day" tickFormatter={(d: string) => d.slice(5)} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} axisLine={false} tickLine={false} minTickGap={24} />
          <YAxis tickFormatter={(v: number) => inr(v)} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} axisLine={false} tickLine={false} width={70} />
          <Tooltip
            formatter={(v, name) => (name === 'mrrPaise' ? [inr(Number(v)), 'MRR'] : [v, 'Clients'])}
            contentStyle={{ background: 'var(--popover)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }}
          />
          <Line type="monotone" dataKey="mrrPaise" stroke="var(--primary)" strokeWidth={2} dot={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

import Link from 'next/link';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AlertSettings } from '@/components/admin/alert-settings';
import { CollectedChart, MrrTrend } from '@/components/admin/dashboard-charts';
import { getPlatformAdmin } from '@/lib/platform/admin-auth';
import { loadDashboard, type AttentionItem } from '@/lib/platform/dashboard';
import { supabaseAdmin } from '@/lib/automations/admin-client';

const inr = (paise: number) => `₹${Math.round(paise / 100).toLocaleString('en-IN')}`;
const num = (n: number) => n.toLocaleString('en-IN');

const KIND_LABEL: Record<AttentionItem['kind'], string> = {
  low_wallet: 'Low wallet',
  expiring: 'Plan ending',
  past_due: 'Past due',
  trial_ending: 'Trial ending',
  number_down: 'Number down',
  pending: 'Not activated',
};

function Stat({ label, value, hint, href }: { label: string; value: string; hint?: string; href?: string }) {
  const body = (
    <Card className="h-full">
      <CardContent className="space-y-1 p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="text-2xl font-semibold text-foreground">{value}</p>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
  return href ? (
    <Link href={href} className="block hover:opacity-90">
      {body}
    </Link>
  ) : (
    body
  );
}

/** Telesure R7: business dashboard (staff only; the layout checks access). */
export default async function AdminHome() {
  const [d, me] = await Promise.all([loadDashboard(), getPlatformAdmin()]);
  const { data: staffRow } = await supabaseAdmin().from('platform_admins').select('daily_alert').eq('user_id', me?.userId ?? '').maybeSingle();
  const c = d.counts;
  const conversion = d.trial.started90d > 0 ? Math.round((d.trial.converted90d / d.trial.started90d) * 100) : null;
  const beforeInrDeadline = Date.now() < Date.UTC(2026, 11, 31, 18, 30);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-foreground">Business</h1>
        <p className="text-sm text-muted-foreground">
          {num(d.clients)} clients · updated {new Date(d.generatedAt).toLocaleTimeString('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' })} IST
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="MRR" value={inr(d.mrrPaise)} hint="Paid plans; yearly ÷ 12, before GST" />
        <Stat label="Active" value={num(c.active)} hint={`${num(c.past_due)} past due · ${num(c.expired)} expired`} href="/admin/clients" />
        <Stat label="On trial" value={num(c.trialing)} hint={conversion === null ? 'No trials in 90 days' : `${conversion}% converted (90 days)`} />
        <Stat label="Waiting for activation" value={num(c.pending)} hint={`${num(c.suspended)} suspended · ${num(c.cancelled)} cancelled`} href="/admin/clients" />
        <Stat label="New this month" value={num(d.newThisMonth)} hint={`${num(d.churnedThisMonth)} lost this month`} />
        <Stat label="Renewals in 7 days" value={num(d.renewals7.count)} hint={`${inr(d.renewals7.paise)} · 30 days: ${num(d.renewals30.count)} (${inr(d.renewals30.paise)})`} />
        <Stat label="Wallet balances" value={inr(d.walletTotalPaise)} hint={`Alert below ${inr(d.lowWalletPaise)} (wallet-billed clients only)`} />
        <Stat
          label="Messages sent this month"
          value={num(d.usage.sent)}
          hint={`${num(d.usage.received)} received · ${num(d.usage.billable)} billable · charged ${inr(d.usage.chargesPaise)}`}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">Needs attention</CardTitle>
            <CardDescription>Low wallets, plans and trials ending in 3 days, past-due plans, numbers down and clients not activated.</CardDescription>
          </CardHeader>
          <CardContent>
            {d.attention.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-emerald-400">
                <CheckCircle2 className="size-4" /> Nothing needs attention.
              </p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {d.attention.map((a) => (
                  <li key={a.key} className="flex items-center gap-3 py-2">
                    <AlertTriangle className={a.severity === 'high' ? 'size-4 text-red-400' : 'size-4 text-amber-400'} />
                    <Link href={`/admin/clients/${a.accountId}`} className="min-w-0 flex-1 truncate font-medium text-foreground hover:underline">
                      {a.client}
                    </Link>
                    <span className="hidden text-xs text-muted-foreground sm:inline">{KIND_LABEL[a.kind]}</span>
                    <span className="text-right text-xs text-muted-foreground">{a.detail}</span>
                  </li>
                ))}
              </ul>
            )}
            {beforeInrDeadline && (
              <p className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                Meta INR billing deadline 31 Dec 2026: WABAs still billed in another currency stop delivering on 1 Jan. Check each
                client&apos;s WABA currency in Meta Business Manager, and use &quot;Move to a new WhatsApp Business Account&quot; on the client page if needed.
              </p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">Alerts</CardTitle>
          </CardHeader>
          <CardContent>
            <AlertSettings dailyAlert={(staffRow as { daily_alert?: boolean } | null)?.daily_alert !== false} lowWalletRupees={Math.round(d.lowWalletPaise / 100)} />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">Collected per month</CardTitle>
            <CardDescription>Paid plans and wallet recharges, before GST.</CardDescription>
          </CardHeader>
          <CardContent>
            <CollectedChart data={d.collected} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">MRR trend</CardTitle>
            <CardDescription>One snapshot a day.</CardDescription>
          </CardHeader>
          <CardContent>
            <MrrTrend data={d.trend} />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-foreground">Top clients this month</CardTitle>
          <CardDescription>By messages sent.</CardDescription>
        </CardHeader>
        <CardContent>
          {d.topClients.length === 0 ? (
            <p className="text-sm text-muted-foreground">No messages yet this month.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-muted-foreground">
                  <th className="pb-2 font-normal">Client</th>
                  <th className="pb-2 text-right font-normal">Sent</th>
                  <th className="pb-2 text-right font-normal">Charged</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {d.topClients.map((t) => (
                  <tr key={t.accountId}>
                    <td className="py-2">
                      <Link href={`/admin/clients/${t.accountId}`} className="text-foreground hover:underline">
                        {t.name}
                      </Link>
                    </td>
                    <td className="py-2 text-right">{num(t.sent)}</td>
                    <td className="py-2 text-right">{inr(t.chargesPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

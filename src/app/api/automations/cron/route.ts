import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import {
  claimPendingExecution,
  expireAwaitingReplies,
  requeueStalledExecutions,
  resumePendingExecution,
  runScheduledAutomations,
} from '@/lib/automations/engine'
import type { AutomationContext } from '@/lib/automations/engine'
import { runDueScheduledBroadcasts } from '@/lib/whatsapp/broadcast-scheduler'
import { sweepAbandonedCarts } from '@/lib/commerce/process'
import { sendPendingConversions } from '@/lib/ads/conversions'
import { drainWebhookOutbox } from '@/lib/webhooks/outbox'
import { processCrmQueue } from '@/lib/crm/sync'
import { runCsatRequests, runSlaSweep } from '@/lib/support/jobs'

/**
 * Drain due `automation_pending_executions` rows. Meant to be hit
 * on a schedule (Vercel Cron / external pinger) — requires a shared
 * secret via the `x-cron-secret` header to match
 * `AUTOMATION_CRON_SECRET`.
 *
 * The claim step (status = 'running') serves as a simple lock so
 * overlapping invocations don't double-process rows. Best-effort
 * only; expensive SELECT ... FOR UPDATE is avoided in favor of a
 * two-step UPDATE-by-id.
 */
// Scheduled broadcasts are sent from here, sequentially, in a time budget.
export const maxDuration = 300

/** Time left for scheduled broadcasts after the automation work. */
const BROADCAST_BUDGET_MS = 200_000

export async function GET(request: Request) {
  const tickStartedAt = Date.now()
  const expected = process.env.AUTOMATION_CRON_SECRET
  if (!expected) {
    return NextResponse.json({ error: 'cron not configured' }, { status: 503 })
  }
  const supplied = request.headers.get('x-cron-secret') ?? ''
  const suppliedBuf = Buffer.from(supplied)
  const expectedBuf = Buffer.from(expected)
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Close out wait_for_reply runs whose 24h reply window lapsed. The
  // webhook already refuses to resume them; this just settles their
  // status and explains the outcome on the log.
  const expired = await expireAwaitingReplies()
  const requeued = await requeueStalledExecutions()
  // Time-based automations whose schedule came due since their last run.
  const scheduled = await runScheduledAutomations()

  const admin = supabaseAdmin()
  const { data: due, error } = await admin
    .from('automation_pending_executions')
    .select('*')
    .eq('status', 'pending')
    .lte('run_at', new Date().toISOString())
    .order('run_at', { ascending: true })
    .limit(50)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  let processed = 0
  for (const row of due ?? []) {
    if (!(await claimPendingExecution(row.id as string))) continue

    await resumePendingExecution({
      id: row.id as string,
      automation_id: row.automation_id as string,
      // account_id is NOT NULL on automation_pending_executions
      // post-017; the engine uses it for tenant-scoped lookups.
      account_id: row.account_id as string,
      user_id: row.user_id as string,
      contact_id: (row.contact_id as string | null) ?? null,
      log_id: (row.log_id as string | null) ?? null,
      parent_step_id: (row.parent_step_id as string | null) ?? null,
      branch: (row.branch as 'yes' | 'no' | null) ?? null,
      next_step_position: row.next_step_position as number,
      parked_step_id: (row.parked_step_id as string | null) ?? null,
      context: (row.context as AutomationContext) ?? {},
    })
    processed++
  }

  // Scheduled broadcasts that are due, in whatever time this tick has left.
  const broadcasts = await runDueScheduledBroadcasts({
    budgetMs: Math.max(0, BROADCAST_BUDGET_MS - (Date.now() - tickStartedAt)),
  })

  // Telesure R3: abandoned-cart reminders for connected Shopify stores.
  // Never lets a store problem fail the rest of the tick.
  let abandonedCarts = 0
  try {
    abandonedCarts = (await sweepAbandonedCarts()).reminded
  } catch (err) {
    console.error('[cron] abandoned-cart sweep failed', err)
  }

  // Telesure R4: queued ad conversions to Meta's Conversions API.
  let conversions = { sent: 0, failed: 0, skipped: 0 }
  try {
    conversions = await sendPendingConversions()
  } catch (err) {
    console.error('[cron] conversions send failed', err)
  }

  // Telesure R4: webhook events queued by database triggers.
  let webhookEvents = 0
  try {
    webhookEvents = await drainWebhookOutbox()
  } catch (err) {
    console.error('[cron] webhook outbox failed', err)
  }

  // Telesure R4: HubSpot / Zoho / LeadSquared sync.
  let crmJobs = 0
  try {
    crmJobs = await processCrmQueue()
  } catch (err) {
    console.error('[cron] crm sync failed', err)
  }

  // Telesure R5: SLA alerts and CSAT requests.
  let slaAlerts = 0
  let csatRequests = 0
  try {
    slaAlerts = await runSlaSweep()
    csatRequests = await runCsatRequests()
    // Telesure R5: keep one year of audit log.
    await supabaseAdmin().rpc('prune_audit_log')
  } catch (err) {
    console.error('[cron] support jobs failed', err)
  }

  // Telesure R6: give queued team chats to agents who became free.
  let teamAssigned = 0
  try {
    const { runTeamQueueSweep } = await import('@/lib/teams/route')
    teamAssigned = await runTeamQueueSweep(supabaseAdmin())
  } catch (err) {
    console.error('[cron] team queue sweep failed', err)
  }

  // Telesure R6: Monday weekly summary for owners and admins.
  let weeklyReports = 0
  try {
    const { runWeeklyReports } = await import('@/lib/reports/weekly')
    weeklyReports = await runWeeklyReports(supabaseAdmin())
  } catch (err) {
    console.error('[cron] weekly reports failed', err)
  }

  // Telesure R6: weekly website re-crawl (one source per tick) and action-log pruning.
  let recrawled = 0
  try {
    const { runWeeklyRecrawl } = await import('@/lib/ai/knowledge-sources')
    recrawled = await runWeeklyRecrawl(supabaseAdmin())
    await supabaseAdmin().rpc('prune_ai_action_runs')
  } catch (err) {
    console.error('[cron] AI source jobs failed', err)
  }

  // Telesure R7: drip sequences (auto-enrol hourly per sequence, then due sends).
  let sequenceSends = 0
  let sequenceEnrolled = 0
  try {
    const { runSequenceAutoEnrol, runSequences } = await import('@/lib/sequences/run')
    sequenceEnrolled = await runSequenceAutoEnrol(supabaseAdmin())
    sequenceSends = await runSequences(supabaseAdmin())
  } catch (err) {
    console.error('[cron] sequences failed', err)
  }

  // Telesure R7: free-trial reminders (3 days, 1 day, last day).
  let trialReminders = 0
  try {
    const { runTrialReminders } = await import('@/lib/platform/trials')
    trialReminders = await runTrialReminders(supabaseAdmin())
  } catch (err) {
    console.error('[cron] trial reminders failed', err)
  }

  // Telesure R7: daily business snapshot and 09:00 IST staff alert.
  let platformDaily: { snapshot: boolean; alerted: number } | null = null
  try {
    const { runPlatformDaily } = await import('@/lib/platform/dashboard')
    platformDaily = await runPlatformDaily(supabaseAdmin())
  } catch (err) {
    console.error('[cron] platform daily failed', err)
  }

  // Telesure R7: Coexistence — messages sent from the phone app, past chats
  // and app contacts captured by the webhook (switched off until approved).
  let coexistence: { processed: number; failed: number } | null = null
  try {
    const { runCoexistenceEvents } = await import('@/lib/whatsapp/coexistence')
    coexistence = await runCoexistenceEvents(supabaseAdmin())
  } catch (err) {
    console.error('[cron] coexistence failed', err)
  }

  return NextResponse.json({ processed, expired, requeued, scheduled, broadcasts, abandonedCarts, conversions, webhookEvents, crmJobs, slaAlerts, csatRequests, teamAssigned, weeklyReports, recrawled, trialReminders, platformDaily, sequenceSends, sequenceEnrolled, coexistence })
}

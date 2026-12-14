// ============================================================
// Scheduled broadcasts.
//
// The wizard saves a scheduled campaign as status 'scheduled' with
// `scheduled_at` and all its recipient rows ('pending', params frozen).
// The automations cron calls `runDueScheduledBroadcasts` every few
// minutes; once a campaign is due it is sent server-side through the
// same machinery as Resume (`planBroadcastResume` + `deliverBroadcast`),
// so phone-variant retry, opt-out skipping and the delivery lock all
// apply unchanged.
//
// A campaign too big for one cron tick stays 'sending' with recipients
// still pending; because it has a `scheduled_at`, the next tick picks
// it up again. Broadcasts sent from the wizard right away never have a
// `scheduled_at`, so the scheduler leaves those to the wizard / Resume.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';

import { supabaseAdmin } from '@/lib/automations/admin-client';
import { accountHasFeature } from '@/lib/platform/features';
import {
  BroadcastError,
  deliverBroadcast,
  finalizeBroadcastStatus,
} from '@/lib/whatsapp/broadcast-core';
import {
  claimBroadcastDelivery,
  markBroadcastSending,
  planBroadcastResume,
  releaseBroadcastDelivery,
} from '@/lib/whatsapp/broadcast-resume';

/** Recipients sent per pass; the time budget is checked between passes. */
export const SCHEDULED_PASS_SIZE = 100;

/** Due campaigns looked at per cron tick. */
const MAX_BROADCASTS_PER_TICK = 20;

export interface ScheduledBroadcastResult {
  /** Campaigns that sent at least one pass this tick. */
  started: number;
  /** Recipients handed to Meta (or skipped as opted out) this tick. */
  recipients: number;
}

interface DueRow {
  id: string;
  account_id: string;
  status: string;
}

/**
 * Send the scheduled broadcasts that are due, within `budgetMs`.
 * Never throws.
 */
export async function runDueScheduledBroadcasts(
  options: { budgetMs: number; now?: Date; db?: SupabaseClient },
): Promise<ScheduledBroadcastResult> {
  const result: ScheduledBroadcastResult = { started: 0, recipients: 0 };
  const startedAt = Date.now();
  const outOfTime = () => Date.now() - startedAt >= options.budgetMs;
  const now = options.now ?? new Date();

  try {
    const db = options.db ?? supabaseAdmin();
    const { data, error } = await db
      .from('broadcasts')
      .select('id, account_id, status')
      .in('status', ['scheduled', 'sending'])
      .not('scheduled_at', 'is', null)
      .lte('scheduled_at', now.toISOString())
      .order('scheduled_at', { ascending: true })
      .limit(MAX_BROADCASTS_PER_TICK);
    if (error) {
      console.error('[broadcast-scheduler] due lookup failed:', error.message);
      return result;
    }

    for (const row of (data ?? []) as DueRow[]) {
      if (outOfTime()) break;
      // Telesure plan: hold scheduled campaigns while the plan lacks
      // scheduling (or the account isn't active); they send once fixed.
      if (!(await accountHasFeature(row.account_id, 'scheduling'))) continue;
      // The same lock Resume uses: a cron tick and a manual "Send now"
      // (or two overlapping ticks) can never both send this campaign.
      if (!(await claimBroadcastDelivery(db, row.account_id, row.id))) continue;
      let sentAPass = false;
      try {
        while (!outOfTime()) {
          let plan;
          let remaining: number;
          try {
            ({ plan, remaining } = await planBroadcastResume(
              db,
              row.account_id,
              row.id,
              'pending',
              SCHEDULED_PASS_SIZE,
            ));
          } catch (err) {
            if (err instanceof BroadcastError && err.code === 'nothing_to_resume') {
              await finalizeBroadcastStatus(db, row.id);
            } else if (!(err instanceof BroadcastError) || err.code === 'internal') {
              // Transient (a failed read): leave it for the next tick.
              console.error(
                '[broadcast-scheduler] pass failed, will retry',
                row.id,
                err instanceof Error ? err.message : err,
              );
            } else {
              // WhatsApp not configured, template broken, … Retrying every
              // tick won't fix it; fail the campaign so it shows up. Its
              // recipients stay pending, so Resume can send them once fixed.
              console.error(
                '[broadcast-scheduler] cannot send',
                row.id,
                err instanceof Error ? err.message : err,
              );
              await db
                .from('broadcasts')
                .update({ status: 'failed', updated_at: new Date().toISOString() })
                .eq('id', row.id);
            }
            break;
          }

          if (!sentAPass) {
            await markBroadcastSending(db, row.id);
            sentAPass = true;
            result.started++;
          }
          await deliverBroadcast(db, plan);
          result.recipients += plan.planned.length;
          if (remaining === 0) break;
        }
      } catch (err) {
        console.error(
          '[broadcast-scheduler] delivery threw:',
          row.id,
          err instanceof Error ? err.message : err,
        );
      } finally {
        await releaseBroadcastDelivery(db, row.id);
      }
    }
  } catch (err) {
    console.error('[broadcast-scheduler] tick failed:', err);
  }
  return result;
}

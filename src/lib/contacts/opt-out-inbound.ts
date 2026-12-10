import type { SupabaseClient } from '@supabase/supabase-js';
import { engineSendText } from '@/lib/automations/meta-send';
import { getT } from '@/lib/i18n/translate';
import { setContactOptOut, type OptKeyword } from './opt-out';

const t = getT('OptOut');

/**
 * Apply an inbound STOP / START keyword: tag or untag the contact and,
 * when the state actually changed, confirm it to the customer. The
 * confirmation is a free-form reply, allowed because the customer just
 * wrote to us (the 24h service window is open).
 *
 * Never throws: it runs inside the webhook's `after()` block.
 */
export async function handleInboundOptKeyword(
  db: SupabaseClient,
  args: {
    keyword: OptKeyword;
    accountId: string;
    userId: string;
    contactId: string;
    conversationId: string;
  },
): Promise<void> {
  try {
    const changed = await setContactOptOut(db, {
      accountId: args.accountId,
      userId: args.userId,
      contactId: args.contactId,
      optedOut: args.keyword === 'stop',
    });
    if (!changed) return;
    await engineSendText({
      accountId: args.accountId,
      userId: args.userId,
      conversationId: args.conversationId,
      contactId: args.contactId,
      text: args.keyword === 'stop' ? t('stopConfirmation') : t('startConfirmation'),
    });
  } catch (err) {
    console.error('[opt-out] inbound keyword handling failed:', err);
  }
}

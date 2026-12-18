// ============================================================
// Outbound webhook event vocabulary — pure, no I/O.
//
// An endpoint subscribes to one or more of these. Adding an event is
// one entry here plus a `dispatchWebhookEvent` call at the source of
// the event (the DB stores subscriptions as a free `text[]`, so no
// migration is needed — same model as API scopes).
// ============================================================

export const WEBHOOK_EVENTS = [
  'message.received', // an inbound WhatsApp message landed
  'message.status_updated', // a sent message advanced (sent/delivered/read)
  'conversation.created', // a new conversation was opened for a contact
  'form.submitted', // Telesure R4: a customer submitted a WhatsApp Form
  // Telesure R4 M3 (Zapier / Pabbly / Sheets):
  'contact.created', // a contact was added (any source)
  'contact.tag_added', // a tag was put on a contact
  'deal.created', // a deal was created
  'deal.stage_changed', // a deal moved to another stage
  'deal.won', // a deal was marked won
  'order.placed', // a connected store reported a new order
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Human-readable descriptions (surfaced in docs / a future UI). */
export const WEBHOOK_EVENT_DESCRIPTIONS: Record<WebhookEvent, string> = {
  'message.received': 'An inbound message was received from a contact',
  'message.status_updated':
    'A message you sent changed delivery status (sent/delivered/read/failed)',
  'conversation.created': 'A new conversation was opened',
  'form.submitted': 'A customer submitted a WhatsApp Form (answers included)',
  'contact.created': 'A contact was added (inbox, import, API, form or store)',
  'contact.tag_added': 'A tag was added to a contact',
  'deal.created': 'A deal was created',
  'deal.stage_changed': 'A deal moved to another pipeline stage',
  'deal.won': 'A deal was marked won',
  'order.placed': 'A connected Shopify or WooCommerce store reported a new order',
};

/** Type-narrow an unknown value into a valid `WebhookEvent`. */
export function isWebhookEvent(value: unknown): value is WebhookEvent {
  return (
    typeof value === 'string' &&
    (WEBHOOK_EVENTS as readonly string[]).includes(value)
  );
}

/**
 * Validate + de-duplicate a caller-supplied event list. Returns the
 * cleaned list, or `null` if any entry is unknown (callers turn that
 * into a 400). An empty list is rejected as `null` too — an endpoint
 * subscribed to nothing is almost certainly a mistake.
 */
export function normalizeEvents(input: unknown): WebhookEvent[] | null {
  if (!Array.isArray(input) || input.length === 0) return null;
  const out: WebhookEvent[] = [];
  for (const entry of input) {
    if (!isWebhookEvent(entry)) return null;
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

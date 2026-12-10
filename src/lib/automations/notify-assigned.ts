/**
 * Browser-side: tell the server a conversation was just assigned so it
 * can fire `conversation_assigned` automations. Fire-and-forget — the
 * assignment already succeeded, and an automation failing must never
 * look like the assignment failed.
 */
export function notifyConversationAssigned(conversationId: string): void {
  void fetch('/api/automations/assigned', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversation_id: conversationId }),
  }).catch((err) => console.warn('[automations] assigned notify failed:', err))
}

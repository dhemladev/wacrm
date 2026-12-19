// ============================================================
// Push notifications (Telesure R5 M2): pure helpers.
// ============================================================

/** platform_alert: Telesure staff daily alert (R7); opted out per staff member in /admin.
 *  account: trial and plan alerts for owners/admins (R7), always sent. */
export type PushKind = 'new_message' | 'assigned' | 'sla' | 'weekly_report' | 'test' | 'platform_alert' | 'account';

export interface PushPayload {
  title: string;
  body: string;
  /** Opened on tap (same-origin path). */
  url: string;
  /** Replaces an earlier notification with the same tag on the device. */
  tag: string;
  /** Lets the service worker skip the alert when that chat is on screen. */
  conversationId?: string;
}

/** Only real browser push services (the server POSTs to this address). */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9.-]+\.push\.apple\.com$/,
];

export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function inboxUrl(conversationId: string): string {
  return `/inbox?c=${encodeURIComponent(conversationId)}`;
}

export function messagePayload(args: { conversationId: string; contactName: string; text: string | null }): PushPayload {
  return {
    title: clip(args.contactName || 'New message', 60),
    body: clip(args.text?.trim() || 'Sent an attachment', 140),
    url: inboxUrl(args.conversationId),
    tag: `chat-${args.conversationId}`,
    conversationId: args.conversationId,
  };
}

/** Notification row type → the preference switch that controls it. */
export function kindForNotificationType(type: string): PushKind | null {
  if (type === 'conversation_assigned') return 'assigned';
  if (type === 'sla_breach') return 'sla';
  if (type === 'weekly_report') return 'weekly_report';
  if (type === 'trial_ending') return 'account';
  return null;
}

export function notificationPayload(n: {
  id: string;
  title: string;
  body: string | null;
  conversation_id: string | null;
  type?: string;
}): PushPayload {
  return {
    title: clip(n.title, 60),
    body: clip(n.body ?? '', 140),
    url: n.conversation_id ? inboxUrl(n.conversation_id) : n.type === 'weekly_report' ? '/reports' : '/inbox',
    tag: `note-${n.id}`,
    ...(n.conversation_id ? { conversationId: n.conversation_id } : {}),
  };
}

export interface Preferences {
  new_message: boolean;
  assigned: boolean;
  sla: boolean;
  weekly_report: boolean;
}

export const DEFAULT_PREFERENCES: Preferences = { new_message: true, assigned: true, sla: true, weekly_report: true };

export function wants(prefs: Partial<Preferences> | null | undefined, kind: PushKind): boolean {
  if (kind === 'test' || kind === 'platform_alert' || kind === 'account') return true;
  const p = { ...DEFAULT_PREFERENCES, ...(prefs ?? {}) };
  return p[kind];
}

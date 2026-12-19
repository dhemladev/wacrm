/**
 * Telesure click tracking (R2 M2): pure helpers shared by the template
 * builder (browser) and the send path / redirect route (server).
 *
 * A tracked URL button is submitted to Meta as `<base>/{{1}}`; each
 * send fills {{1}} with a fresh 7-character code that /r/<code>
 * resolves to the real destination.
 */

import type { MessageTemplate, TemplateButton } from '@/types';

export const LINK_CODE_LENGTH = 7;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const LINK_CODE_RE = /^[A-Za-z0-9]{7}$/;

/** Where tracked links point. No trailing slash. */
export function shortLinkBase(): string {
  const explicit = process.env.NEXT_PUBLIC_SHORT_LINK_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const site = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || 'https://wacrm.telesure.in').replace(/\/+$/, '');
  return `${site}/r`;
}

/** The Meta template URL for a tracked button: `<base>/{{1}}`. */
export function trackedButtonUrl(base: string = shortLinkBase()): string {
  return `${base}/{{1}}`;
}

/** Example value Meta needs for the {{1}} suffix. */
export const TRACKED_EXAMPLE_CODE = 'Ab3x9Kq';

/** Random 7-character base62 code (rejection sampling, no modulo bias). */
export function generateLinkCode(random: (n: number) => Uint8Array = randomBytes): string {
  let out = '';
  while (out.length < LINK_CODE_LENGTH) {
    for (const b of random(16)) {
      if (b >= 248) continue; // 248 = 62 * 4
      out += ALPHABET[b % 62];
      if (out.length === LINK_CODE_LENGTH) break;
    }
  }
  return out;
}

function randomBytes(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

/** Only plain http(s) destinations, never javascript:, data: etc. */
export function isValidDestination(value: string | null | undefined): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (trimmed.length > 2000) return false;
  try {
    const url = new URL(trimmed);
    return (url.protocol === 'https:' || url.protocol === 'http:') && Boolean(url.hostname);
  } catch {
    return false;
  }
}

/** A URL button with a single {{1}} suffix, the shape tracking needs. */
function isDynamicUrlButton(button: TemplateButton | undefined): boolean {
  return button?.type === 'URL' && /\{\{1\}\}\s*$/.test(button.url);
}

/**
 * The tracked buttons of a template: index + destination, for URL
 * buttons whose stored destination is valid.
 */
export function trackedButtons(
  template: Pick<MessageTemplate, 'buttons' | 'link_destinations'> | null | undefined,
): { index: number; destination: string }[] {
  const destinations = template?.link_destinations;
  if (!destinations || typeof destinations !== 'object') return [];
  const out: { index: number; destination: string }[] = [];
  for (const [key, destination] of Object.entries(destinations)) {
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0) continue;
    if (typeof destination !== 'string' || !isValidDestination(destination)) continue;
    if (!isDynamicUrlButton(template?.buttons?.[index])) continue;
    out.push({ index, destination: destination.trim() });
  }
  return out.sort((a, b) => a.index - b.index);
}

/**
 * Split builder buttons (which carry `destination` on tracked URL
 * buttons) into the stored `buttons` and `link_destinations` columns.
 */
export function splitLinkDestinations(buttons: TemplateButton[] | undefined | null): {
  buttons: TemplateButton[] | null;
  link_destinations: Record<string, string> | null;
} {
  if (!buttons || buttons.length === 0) return { buttons: null, link_destinations: null };
  const destinations: Record<string, string> = {};
  const clean = buttons.map((b, i) => {
    if (b.type !== 'URL') return b;
    const { destination, ...rest } = b;
    if (destination && destination.trim()) destinations[String(i)] = destination.trim();
    return rest;
  });
  return {
    buttons: clean,
    link_destinations: Object.keys(destinations).length > 0 ? destinations : null,
  };
}

/** Put stored destinations back on the buttons, for editing in the builder. */
export function mergeLinkDestinations(
  buttons: TemplateButton[] | undefined | null,
  destinations: Record<string, string> | null | undefined,
): TemplateButton[] {
  return (buttons ?? []).map((b, i) =>
    b.type === 'URL' && destinations?.[String(i)] ? { ...b, destination: destinations[String(i)] } : b,
  );
}

/** Where unknown codes and the bare short domain send visitors. */
export const SHORT_LINK_FALLBACK = 'https://telesure.in';

export type ShortLinkAction =
  | { kind: 'rewrite'; path: string }
  | { kind: 'pass' }
  | { kind: 'home' }
  | { kind: 'not_found' };

/**
 * Middleware routing for short links. On the short-link host only
 * `/<code>` is served (rewritten to `/r/<code>`); `/` goes to
 * telesure.in and everything else is a 404, so the app itself is
 * never reachable there. On the main host `/r/<code>` passes straight
 * through without a session check. Returns null for normal requests.
 */
export function shortLinkAction(
  hostHeader: string | null | undefined,
  pathname: string,
  shortHost: string | null | undefined,
): ShortLinkAction | null {
  const host = (hostHeader ?? '').trim().toLowerCase().replace(/:\d+$/, '');
  const short = (shortHost ?? '').trim().toLowerCase();
  if (short && host === short) {
    if (pathname === '/' || pathname === '') return { kind: 'home' };
    const code = pathname.replace(/^\/+/, '').replace(/\/+$/, '');
    if (LINK_CODE_RE.test(code)) return { kind: 'rewrite', path: `/r/${code}` };
    if (pathname.startsWith('/r/')) return { kind: 'pass' };
    // Telesure R7: WhatsApp links (/w/<code>).
    if (/^\/w\/[a-z0-9]{6}\/?$/.test(pathname)) return { kind: 'pass' };
    return { kind: 'not_found' };
  }
  if (pathname.startsWith('/r/') || pathname.startsWith('/w/')) return { kind: 'pass' };
  return null;
}

/**
 * Link-preview fetchers and crawlers. Their requests still redirect
 * but aren't counted as clicks (WhatsApp fetches a preview as soon as
 * the message arrives).
 */
const BOT_UA =
  /(whatsapp|facebookexternalhit|facebot|meta-externalagent|telegrambot|twitterbot|slackbot|discordbot|linkedinbot|skypeuripreview|googlebot|bingbot|applebot|bot\b|crawler|spider|preview|headlesschrome|curl\/|wget\/|python-requests)/i;

export function isLinkPreviewBot(userAgent: string | null | undefined): boolean {
  if (!userAgent) return true;
  return BOT_UA.test(userAgent);
}

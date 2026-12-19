// ============================================================
// Telesure R6: read a client's website for the AI knowledge base.
// Same-site pages only, from sitemap.xml or by following links, up to
// 50 pages. Every request goes through the SSRF-safe pinned fetch.
// ============================================================

import { isDeliverableUrl } from '@/lib/webhooks/ssrf';
import { pinnedFetch } from '@/lib/webhooks/pinned-fetch';

export const MAX_PAGES = 50;
export const PAGE_TIMEOUT_MS = 10_000;
export const PAGE_MAX_BYTES = 2 * 1024 * 1024;
export const MIN_PAGE_TEXT = 200;
const MAX_REDIRECTS = 3;
const SKIP_EXT = /\.(pdf|jpe?g|png|gif|webp|svg|ico|css|js|json|xml|zip|rar|gz|mp4|mp3|webm|avi|mov|docx?|xlsx?|pptx?|woff2?|ttf)$/i;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', copy: '©', reg: '®', rupee: '₹' };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Page title and readable text (scripts, styles, menus and footers removed). */
export function htmlToText(html: string): { title: string; text: string } {
  const title = decodeEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/\s+/g, ' ').trim()).slice(0, 200);
  let body = html.replace(/<!--[\s\S]*?-->/g, ' ');
  // Prefer <main> / <article> when the page has one.
  const main = body.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? body.match(/<article[\s\S]*?<\/article>/i)?.[0];
  if (main && main.length > 500) body = main;
  body = body
    .replace(/<(script|style|noscript|svg|template|iframe|nav|footer|header|form)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|li|h[1-6]|tr|table|ul|ol|blockquote|pre|dd|dt)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, ' ');
  const text = decodeEntities(body)
    .split('\n')
    .map((l) => l.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  return { title, text };
}

function sameSite(a: URL, b: URL): boolean {
  return a.hostname.replace(/^www\./, '') === b.hostname.replace(/^www\./, '');
}

/** Canonical form for de-duplication: no hash, no trailing slash. */
export function normaliseUrl(raw: string, base?: string): string | null {
  try {
    const u = new URL(raw, base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    if (u.pathname !== '/' && u.pathname.endsWith('/')) u.pathname = u.pathname.slice(0, -1);
    return u.toString();
  } catch {
    return null;
  }
}

/** Same-site page links from a page. */
export function extractLinks(html: string, pageUrl: string): string[] {
  const base = new URL(pageUrl);
  const out = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"'#][^"']*)["']/gi)) {
    const href = decodeEntities(m[1].trim());
    if (/^(mailto|tel|javascript|whatsapp):/i.test(href)) continue;
    const n = normaliseUrl(href, pageUrl);
    if (!n) continue;
    const u = new URL(n);
    if (!sameSite(u, base) || SKIP_EXT.test(u.pathname)) continue;
    out.add(n);
  }
  return [...out];
}

/** <loc> entries of a sitemap or sitemap index. */
export function parseSitemap(xml: string): { pages: string[]; sitemaps: string[] } {
  const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => decodeEntities(m[1]));
  if (/<sitemapindex/i.test(xml)) return { pages: [], sitemaps: locs };
  return { pages: locs, sitemaps: [] };
}

async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < max) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(buf.subarray(0, Math.min(total, max)));
}

/** GET a same-site URL (following up to 3 same-site redirects). Null when unusable. */
export async function fetchSitePage(url: string, kind: 'html' | 'xml' = 'html'): Promise<{ url: string; body: string } | null> {
  let current = url;
  const start = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!(await isDeliverableUrl(current).catch(() => false))) return null;
    let res: Response;
    try {
      res = await pinnedFetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'Telesure-WACRM-KnowledgeBot/1.0 (+https://telesure.in)',
          Accept: kind === 'xml' ? 'application/xml,text/xml;q=0.9,*/*;q=0.5' : 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
        },
        signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
      });
    } catch {
      return null;
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      const next = loc ? normaliseUrl(loc, current) : null;
      if (!next || !sameSite(new URL(next), start)) return null;
      current = next;
      continue;
    }
    if (!res.ok) return null;
    const type = res.headers.get('content-type') ?? '';
    if (kind === 'html' && !/text\/html|application\/xhtml/i.test(type)) return null;
    return { url: current, body: await readCapped(res, PAGE_MAX_BYTES) };
  }
  return null;
}

export interface CrawledPage {
  url: string;
  title: string;
  text: string;
}

/**
 * Crawl a site: sitemap first, else breadth-first from the start page.
 * `fetcher` is injectable for tests.
 */
export async function crawlSite(
  startUrl: string,
  opts: { maxPages?: number; budgetMs?: number; fetcher?: typeof fetchSitePage } = {},
): Promise<{ pages: CrawledPage[]; tried: number }> {
  const maxPages = Math.min(opts.maxPages ?? MAX_PAGES, MAX_PAGES);
  const deadline = Date.now() + (opts.budgetMs ?? 150_000);
  const fetcher = opts.fetcher ?? fetchSitePage;
  const start = normaliseUrl(startUrl);
  if (!start) return { pages: [], tried: 0 };
  const origin = new URL(start).origin;

  // 1. sitemap (and one level of sitemap index)
  const queue: string[] = [];
  const sm = await fetcher(`${origin}/sitemap.xml`, 'xml');
  if (sm) {
    const parsed = parseSitemap(sm.body);
    const pages = [...parsed.pages];
    for (const child of parsed.sitemaps.slice(0, 5)) {
      if (pages.length >= maxPages * 2) break;
      const c = await fetcher(child, 'xml');
      if (c) pages.push(...parseSitemap(c.body).pages);
    }
    for (const p of pages) {
      const n = normaliseUrl(p);
      if (n && sameSite(new URL(n), new URL(start)) && !SKIP_EXT.test(new URL(n).pathname)) queue.push(n);
    }
  }
  // Start page first either way.
  queue.unshift(start);

  const seen = new Set<string>();
  const pages: CrawledPage[] = [];
  let tried = 0;
  const useLinks = queue.length <= 1;
  while (queue.length > 0 && pages.length < maxPages && tried < maxPages * 2 && Date.now() < deadline) {
    const url = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);
    tried++;
    const page = await fetcher(url, 'html');
    if (!page) continue;
    seen.add(normaliseUrl(page.url) ?? page.url);
    const { title, text } = htmlToText(page.body);
    if (text.length >= MIN_PAGE_TEXT) pages.push({ url: page.url, title: title || new URL(page.url).pathname, text: text.slice(0, 50_000) });
    if (useLinks) for (const l of extractLinks(page.body, page.url)) if (!seen.has(l)) queue.push(l);
  }
  return { pages, tried };
}

// ============================================================
// Telesure R6: website and PDF knowledge sources (server-only).
// Each crawled page / PDF becomes an ai_knowledge_documents row tied to
// its source, so retrieval works exactly as for typed documents.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { loadEmbeddingsKey } from './config';
import { ingestDocument } from './knowledge';
import { crawlSite, type CrawledPage } from './crawl';

export const PDF_MAX_BYTES = 10 * 1024 * 1024;
export const PDF_MAX_TEXT = 200_000;
export const MAX_SOURCES = 20;

async function replaceDocuments(
  db: SupabaseClient,
  accountId: string,
  sourceId: string,
  createdBy: string | null,
  docs: { title: string; content: string; url: string | null }[],
): Promise<void> {
  await db.from('ai_knowledge_documents').delete().eq('source_id', sourceId).eq('account_id', accountId);
  const { key } = await loadEmbeddingsKey(db, accountId);
  for (const d of docs) {
    const { data: row, error } = await db
      .from('ai_knowledge_documents')
      .insert({ account_id: accountId, created_by: createdBy, title: d.title.slice(0, 200), content: d.content, source_id: sourceId, source_url: d.url })
      .select('id')
      .single();
    if (error || !row) throw new Error(error?.message ?? 'Could not save a page.');
    await ingestDocument(db, accountId, { embeddingsApiKey: key }, (row as { id: string }).id, d.content);
  }
}

/** Crawl (or re-crawl) a website source. Never throws; records the outcome on the source. */
export async function crawlWebsiteSource(
  db: SupabaseClient,
  accountId: string,
  sourceId: string,
  opts: { crawl?: typeof crawlSite } = {},
): Promise<{ ok: boolean; pages: number; error: string | null }> {
  const { data: src } = await db
    .from('ai_knowledge_sources')
    .select('id, url, created_by')
    .eq('id', sourceId)
    .eq('account_id', accountId)
    .eq('kind', 'website')
    .maybeSingle();
  const s = src as { id: string; url: string; created_by: string | null } | null;
  if (!s) return { ok: false, pages: 0, error: 'Source not found.' };
  await db.from('ai_knowledge_sources').update({ status: 'crawling', error: null, updated_at: new Date().toISOString() }).eq('id', sourceId);
  try {
    const { pages, tried } = await (opts.crawl ?? crawlSite)(s.url);
    if (pages.length === 0) {
      const error = tried === 0 ? 'The website could not be reached.' : 'No readable pages were found (the site may need JavaScript or block bots).';
      await db.from('ai_knowledge_sources').update({ status: 'failed', error, last_crawled_at: new Date().toISOString() }).eq('id', sourceId);
      return { ok: false, pages: 0, error };
    }
    await replaceDocuments(
      db,
      accountId,
      sourceId,
      s.created_by,
      pages.map((p: CrawledPage) => ({ title: p.title, content: `${p.title}\n${p.url}\n\n${p.text}`, url: p.url })),
    );
    await db
      .from('ai_knowledge_sources')
      .update({ status: 'ready', pages: pages.length, error: null, last_crawled_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', sourceId);
    return { ok: true, pages: pages.length, error: null };
  } catch (err) {
    const error = err instanceof Error ? err.message.slice(0, 300) : 'Crawl failed.';
    await db.from('ai_knowledge_sources').update({ status: 'failed', error }).eq('id', sourceId);
    return { ok: false, pages: 0, error };
  }
}

/** Text from a PDF (pure JS). Throws a readable error. */
export async function pdfToText(bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength > PDF_MAX_BYTES) throw new Error('The PDF is larger than 10 MB.');
  if (!(bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) throw new Error('That file is not a PDF.');
  const { extractText, getDocumentProxy } = await import('unpdf');
  let text: string;
  try {
    const pdf = await getDocumentProxy(bytes);
    const out = await extractText(pdf, { mergePages: true });
    text = Array.isArray(out.text) ? out.text.join('\n') : out.text;
  } catch {
    throw new Error('The PDF could not be read (it may be password-protected or damaged).');
  }
  const clean = text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (clean.length < 50) throw new Error('No text found in the PDF (scanned pages need OCR first).');
  return clean.slice(0, PDF_MAX_TEXT);
}

export async function importPdfSource(
  db: SupabaseClient,
  accountId: string,
  createdBy: string,
  fileName: string,
  bytes: Uint8Array,
): Promise<{ id: string; chars: number }> {
  const text = await pdfToText(bytes);
  const name = fileName.replace(/[^\w .()-]/g, '_').slice(0, 120) || 'document.pdf';
  const { data: src, error } = await db
    .from('ai_knowledge_sources')
    .insert({ account_id: accountId, kind: 'pdf', file_name: name, status: 'crawling', created_by: createdBy })
    .select('id')
    .single();
  if (error || !src) throw new Error('Could not save the PDF.');
  const id = (src as { id: string }).id;
  try {
    await replaceDocuments(db, accountId, id, createdBy, [{ title: name, content: text, url: null }]);
    await db.from('ai_knowledge_sources').update({ status: 'ready', pages: 1, last_crawled_at: new Date().toISOString() }).eq('id', id);
  } catch (err) {
    await db.from('ai_knowledge_sources').update({ status: 'failed', error: err instanceof Error ? err.message.slice(0, 300) : 'Import failed.' }).eq('id', id);
    throw err;
  }
  return { id, chars: text.length };
}

/** Cron: re-crawl one website source a week old with auto re-crawl on. */
export async function runWeeklyRecrawl(db: SupabaseClient, now: Date = new Date()): Promise<number> {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const { data } = await db
    .from('ai_knowledge_sources')
    .select('id, account_id')
    .eq('kind', 'website')
    .eq('auto_recrawl', true)
    .neq('status', 'crawling')
    .lt('last_crawled_at', weekAgo)
    .order('last_crawled_at', { ascending: true })
    .limit(1);
  const row = (data ?? [])[0] as { id: string; account_id: string } | undefined;
  if (!row) return 0;
  const r = await crawlWebsiteSource(db, row.account_id, row.id);
  return r.ok ? 1 : 0;
}

import { describe, expect, it } from 'vitest';
import { crawlSite, decodeEntities, extractLinks, htmlToText, normaliseUrl, parseSitemap } from './crawl';
import { pdfToText } from './knowledge-sources';

const page = (body: string, links: string[] = []) =>
  `<html><head><title>T &amp; Co</title><script>var x=1</script></head><body><nav><a href="/menu">Menu</a></nav><main><h1>Welcome</h1><p>${body}</p>${links
    .map((l) => `<a href="${l}">l</a>`)
    .join('')}</main><footer>© footer</footer></body></html>`;

describe('crawler', () => {
  it('turns HTML into readable text', () => {
    const { title, text } = htmlToText(page('We deliver across India&nbsp;in 3 days. Prices from &#8377;499.'));
    expect(title).toBe('T & Co');
    expect(text).toContain('Welcome\nWe deliver across India in 3 days. Prices from ₹499.');
    expect(text).not.toMatch(/var x|footer|Menu/);
    expect(decodeEntities('&lt;b&gt; &#x41;')).toBe('<b> A');
  });

  it('keeps same-site page links only', () => {
    const links = extractLinks(
      '<a href="/about/">A</a><a href="https://www.shop.in/faq#q1">F</a><a href="https://other.com/x">X</a><a href="/file.pdf">P</a><a href="mailto:a@b.c">M</a>',
      'https://shop.in/',
    );
    expect(links).toEqual(['https://shop.in/about', 'https://www.shop.in/faq']);
    expect(normaliseUrl('ftp://x')).toBeNull();
  });

  it('reads sitemaps and sitemap indexes', () => {
    expect(parseSitemap('<urlset><url><loc>https://a.in/x</loc></url></urlset>')).toEqual({ pages: ['https://a.in/x'], sitemaps: [] });
    expect(parseSitemap('<sitemapindex><sitemap><loc>https://a.in/s1.xml</loc></sitemap></sitemapindex>').sitemaps).toEqual(['https://a.in/s1.xml']);
  });

  it('crawls by links when there is no sitemap, skipping thin pages and capping pages', async () => {
    const long = 'Useful content about our products and services. '.repeat(10);
    const site: Record<string, string> = {
      'https://a.in/': page(long, ['/p1', '/p2', '/thin']),
      'https://a.in/p1': page(long, ['/p3']),
      'https://a.in/p2': page(long),
      'https://a.in/p3': page(long),
      'https://a.in/thin': page('short'),
    };
    const fetcher = async (url: string) => (site[url] ? { url, body: site[url] } : null);
    const r = await crawlSite('https://a.in', { fetcher });
    expect(r.pages.map((p) => p.url)).toEqual(['https://a.in/', 'https://a.in/p1', 'https://a.in/p2', 'https://a.in/p3']);
    const capped = await crawlSite('https://a.in', { fetcher, maxPages: 2 });
    expect(capped.pages).toHaveLength(2);
  });

  it('uses the sitemap when there is one', async () => {
    const long = 'Plenty of text on this page for the knowledge base. '.repeat(10);
    const fetcher = async (url: string, kind?: string) => {
      if (kind === 'xml') return url.endsWith('/sitemap.xml') ? { url, body: '<urlset><loc>https://a.in/pricing</loc><loc>https://evil.com/x</loc></urlset>' } : null;
      return { url, body: page(long, ['/not-followed']) };
    };
    const r = await crawlSite('https://a.in/', { fetcher });
    expect(r.pages.map((p) => p.url)).toEqual(['https://a.in/', 'https://a.in/pricing']);
  });
});

/** A tiny one-page PDF with a text line (offsets computed at runtime). */
function tinyPdf(text: string): Uint8Array {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(out);
}

describe('pdf import', () => {
  it('extracts text from a PDF', async () => {
    const text = await pdfToText(tinyPdf('Refunds are processed within seven working days of receiving the item.'));
    expect(text).toContain('Refunds are processed within seven working days');
  });
  it('rejects files that are not PDFs or have no text', async () => {
    await expect(pdfToText(new TextEncoder().encode('hello'))).rejects.toThrow(/not a PDF/);
    await expect(pdfToText(tinyPdf('Hi'))).rejects.toThrow(/No text/);
  });
});

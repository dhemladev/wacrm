'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { FileText, Globe, Loader2, RefreshCw, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface Source {
  id: string;
  kind: 'website' | 'pdf';
  url: string | null;
  file_name: string | null;
  status: 'pending' | 'crawling' | 'ready' | 'failed';
  pages: number;
  auto_recrawl: boolean;
  last_crawled_at: string | null;
  error: string | null;
}

/** Telesure R6: teach the AI from a website or PDFs. */
export function AiSourcesCard({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations('Settings.aiSources');
  const [sources, setSources] = useState<Source[]>([]);
  const [url, setUrl] = useState('');
  const [weekly, setWeekly] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/ai/sources', { cache: 'no-store' });
    if (res.ok) setSources((await res.json()).sources ?? []);
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await fetch('/api/ai/sources', { cache: 'no-store' });
      if (alive && res.ok) setSources((await res.json()).sources ?? []);
    })();
    return () => {
      alive = false;
    };
  }, []);

  async function addWebsite() {
    setBusy('website');
    const res = await fetch('/api/ai/sources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, auto_recrawl: weekly }),
    });
    const body = await res.json().catch(() => ({}));
    setBusy(null);
    if (res.ok) {
      toast.success(t('crawled', { count: body.pages ?? 0 }));
      setUrl('');
    } else toast.error(body.error || t('failed'));
    await load();
  }

  async function uploadPdf(file: File) {
    setBusy('pdf');
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/ai/sources/pdf', { method: 'POST', body: form });
    const body = await res.json().catch(() => ({}));
    setBusy(null);
    if (res.ok) toast.success(t('pdfAdded'));
    else toast.error(body.error || t('failed'));
    if (fileRef.current) fileRef.current.value = '';
    await load();
  }

  async function recrawl(s: Source) {
    setBusy(s.id);
    const res = await fetch(`/api/ai/sources/${s.id}`, { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    setBusy(null);
    if (res.ok) toast.success(t('crawled', { count: body.pages ?? 0 }));
    else toast.error(body.error || t('failed'));
    await load();
  }

  async function remove(s: Source) {
    if (!window.confirm(t('confirmDelete'))) return;
    await fetch(`/api/ai/sources/${s.id}`, { method: 'DELETE' });
    await load();
  }

  async function toggleWeekly(s: Source, v: boolean) {
    setSources((list) => list.map((x) => (x.id === s.id ? { ...x, auto_recrawl: v } : x)));
    await fetch(`/api/ai/sources/${s.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auto_recrawl: v }) });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-foreground">{t('title')}</CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {canEdit && (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={t('urlPlaceholder')} className="min-w-60 flex-1" />
              <Button onClick={() => void addWebsite()} disabled={busy !== null || !url.trim()}>
                {busy === 'website' ? <Loader2 className="size-4 animate-spin" /> : <Globe className="size-4" />}
                {busy === 'website' ? t('crawling') : t('addWebsite')}
              </Button>
            </div>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch checked={weekly} onCheckedChange={setWeekly} />
              {t('weekly')}
            </label>
            <div className="flex items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept="application/pdf,.pdf"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadPdf(f);
                }}
              />
              <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()} disabled={busy !== null}>
                {busy === 'pdf' ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
                {t('addPdf')}
              </Button>
              <span className="text-xs text-muted-foreground">{t('pdfHint')}</span>
            </div>
          </div>
        )}

        {sources.length === 0 ? (
          <p className="text-muted-foreground">{t('empty')}</p>
        ) : (
          <ul className="space-y-2">
            {sources.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
                {s.kind === 'website' ? <Globe className="size-4 text-primary" /> : <FileText className="size-4 text-primary" />}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-foreground">{s.url ?? s.file_name}</p>
                  <p className={s.status === 'failed' ? 'text-xs text-red-400' : 'text-xs text-muted-foreground'}>
                    {s.status === 'failed' ? s.error || t('status.failed') : t(`status.${s.status}`, { count: s.pages })}
                    {s.last_crawled_at && s.status === 'ready' ? ` · ${new Date(s.last_crawled_at).toLocaleDateString()}` : ''}
                  </p>
                </div>
                {canEdit && s.kind === 'website' && (
                  <>
                    <label className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Switch checked={s.auto_recrawl} onCheckedChange={(v) => void toggleWeekly(s, v)} />
                      {t('weeklyShort')}
                    </label>
                    <Button variant="ghost" size="sm" onClick={() => void recrawl(s)} disabled={busy !== null} aria-label={t('recrawl')}>
                      {busy === s.id ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                    </Button>
                  </>
                )}
                {canEdit && (
                  <Button variant="ghost" size="sm" onClick={() => void remove(s)} aria-label={t('delete')}>
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

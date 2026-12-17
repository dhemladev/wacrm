'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Loader2, Lock, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  WRITER_CTAS,
  WRITER_TONES,
  type WriterCta,
  type WriterDraft,
  type WriterTone,
} from '@/lib/ai/campaign-writer';

/**
 * "Write with AI" (Telesure R2 M4): describe the offer, get three
 * template drafts from the account's own AI key, pick one to fill the
 * builder. Nothing is submitted to Meta until the client saves.
 */
export function AiCampaignWriter({
  language,
  category,
  allowed,
  onUse,
}: {
  language: string;
  category: 'Marketing' | 'Utility' | 'Authentication';
  allowed: boolean;
  onUse: (draft: WriterDraft) => void;
}) {
  const t = useTranslations('Settings.templates.writer');
  const [open, setOpen] = useState(false);
  const [offer, setOffer] = useState('');
  const [brand, setBrand] = useState('');
  const [audience, setAudience] = useState('');
  const [tone, setTone] = useState<WriterTone>('friendly');
  const [cta, setCta] = useState<WriterCta>('url');
  const [ctaUrl, setCtaUrl] = useState('');
  const [ctaPhone, setCtaPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [drafts, setDrafts] = useState<WriterDraft[]>([]);

  if (!allowed) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground">
        <Lock className="size-3.5" />
        {t('locked')}
      </div>
    );
  }

  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" className="h-8 text-xs" onClick={() => setOpen(true)}>
        <Sparkles className="size-3.5 text-primary" />
        {t('open')}
      </Button>
    );
  }

  async function generate() {
    setBusy(true);
    setError(null);
    setDrafts([]);
    try {
      const res = await fetch('/api/ai/campaign-writer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          offer,
          brand,
          audience,
          tone,
          language,
          category: category === 'Utility' ? 'Utility' : 'Marketing',
          cta,
          ctaUrl,
          ctaPhone,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError({ message: data.error ?? t('failed'), code: data.code });
        return;
      }
      setDrafts(data.drafts ?? []);
    } catch {
      setError({ message: t('failed') });
    } finally {
      setBusy(false);
    }
  }

  const field = 'bg-muted border-border text-foreground placeholder:text-muted-foreground h-8 text-xs';

  return (
    <div className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
      <div className="flex items-center justify-between">
        <p className="flex items-center gap-1.5 text-sm font-medium text-foreground">
          <Sparkles className="size-4 text-primary" />
          {t('title')}
        </p>
        <Button type="button" variant="ghost" size="icon" className="size-6" onClick={() => setOpen(false)} aria-label={t('close')}>
          <X className="size-3.5" />
        </Button>
      </div>

      <div className="space-y-1">
        <Label className="text-[11px] text-muted-foreground">{t('offer')}</Label>
        <Textarea
          value={offer}
          onChange={(e) => setOffer(e.target.value)}
          maxLength={1000}
          rows={3}
          placeholder={t('offerPlaceholder')}
          className="resize-none border-border bg-muted text-xs text-foreground placeholder:text-muted-foreground"
        />
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <Input value={brand} onChange={(e) => setBrand(e.target.value)} maxLength={120} placeholder={t('brand')} className={field} />
        <Input value={audience} onChange={(e) => setAudience(e.target.value)} maxLength={120} placeholder={t('audience')} className={field} />
        <select
          value={tone}
          onChange={(e) => setTone(e.target.value as WriterTone)}
          className="h-8 rounded-md border border-border bg-muted px-2 text-xs text-foreground"
          aria-label={t('tone')}
        >
          {WRITER_TONES.map((v) => (
            <option key={v} value={v}>
              {t(`tones.${v}`)}
            </option>
          ))}
        </select>
        <select
          value={cta}
          onChange={(e) => setCta(e.target.value as WriterCta)}
          className="h-8 rounded-md border border-border bg-muted px-2 text-xs text-foreground"
          aria-label={t('cta')}
        >
          {WRITER_CTAS.map((v) => (
            <option key={v} value={v}>
              {t(`ctas.${v}`)}
            </option>
          ))}
        </select>
        {cta === 'url' && (
          <Input value={ctaUrl} onChange={(e) => setCtaUrl(e.target.value)} placeholder="https://your-site.com/offer" className={`${field} sm:col-span-2`} />
        )}
        {cta === 'phone' && (
          <Input value={ctaPhone} onChange={(e) => setCtaPhone(e.target.value)} placeholder="+919876543210" className={`${field} sm:col-span-2`} />
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">{t('hint', { language })}</p>

      <Button type="button" size="sm" className="h-8 text-xs" onClick={generate} disabled={busy || offer.trim().length < 10}>
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
        {busy ? t('writing') : drafts.length > 0 ? t('again') : t('generate')}
      </Button>

      {error && (
        <p className="text-xs text-red-400">
          {error.message}{' '}
          {error.code === 'ai_not_configured' || error.code === 'key_decrypt_failed' ? (
            <Link href="/agents" className="underline">
              {t('openAiSettings')}
            </Link>
          ) : null}
        </p>
      )}

      {drafts.length > 0 && (
        <div className="grid gap-2">
          {drafts.map((d, i) => (
            <div key={i} className="space-y-1.5 rounded-md border border-border bg-card p-2.5">
              <p className="font-mono text-[11px] text-muted-foreground">{d.name}</p>
              <p className="whitespace-pre-wrap text-xs text-foreground">{d.body_text}</p>
              {d.footer_text && <p className="text-[11px] text-muted-foreground">{d.footer_text}</p>}
              {d.buttons.length > 0 && (
                <p className="text-[11px] text-primary">{d.buttons.map((b) => b.text).join(' · ')}</p>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                onClick={() => {
                  onUse(d);
                  setOpen(false);
                }}
              >
                {t('use')}
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

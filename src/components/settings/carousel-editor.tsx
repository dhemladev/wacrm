'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ImageIcon, Loader2, Plus, Trash2, Upload, Video, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { uploadAccountMedia, MEDIA_MAX_BYTES_BY_KIND } from '@/lib/storage/upload-media';
import { MEDIA_HEADER_SPECS } from '@/lib/whatsapp/media-header-types';
import { CAROUSEL_LIMITS, extractVariableIndices, TEMPLATE_LIMITS } from '@/lib/whatsapp/template-validators';
import type { CarouselButton, CarouselCard } from '@/types';

type Kind = CarouselCard['header_type'];
type ButtonType = CarouselButton['type'];

export function emptyCarouselButton(type: ButtonType): CarouselButton {
  if (type === 'URL') return { type: 'URL', text: '', url: '' };
  if (type === 'PHONE_NUMBER') return { type: 'PHONE_NUMBER', text: '', phone_number: '' };
  return { type: 'QUICK_REPLY', text: '' };
}

export function emptyCarouselCard(kind: Kind, layout: ButtonType[] = ['QUICK_REPLY']): CarouselCard {
  return { header_type: kind, media_url: '', body_text: '', body_examples: [], buttons: layout.map(emptyCarouselButton) };
}

/**
 * Carousel card editor (Telesure R2 M3). Meta wants every card to look
 * alike, so the media kind, whether cards have text, and the button
 * layout (types and order) are set once for all cards; each card has
 * its own media, text, button labels, links and numbers.
 */
export function CarouselEditor({
  cards,
  onChange,
}: {
  cards: CarouselCard[];
  onChange: (cards: CarouselCard[]) => void;
}) {
  const t = useTranslations('Settings.templates.carousel');
  const [uploading, setUploading] = useState<number | null>(null);
  const kind: Kind = cards[0]?.header_type ?? 'image';
  const layout = (cards[0]?.buttons ?? []).map((b) => b.type);
  const withText = cards.some((c) => c.body_text !== undefined);

  function update(index: number, patch: Partial<CarouselCard>) {
    onChange(cards.map((c, i) => (i === index ? { ...c, ...patch } : c)));
  }

  function setKind(next: Kind) {
    // Switching image ↔ video invalidates every card's media.
    onChange(cards.map((c) => ({ ...c, header_type: next, media_url: '', header_handle: undefined })));
  }

  function setWithText(on: boolean) {
    onChange(
      cards.map((c) =>
        on ? { ...c, body_text: c.body_text ?? '', body_examples: c.body_examples ?? [] } : { ...c, body_text: undefined, body_examples: undefined },
      ),
    );
  }

  function setLayout(next: ButtonType[]) {
    onChange(
      cards.map((c) => ({
        ...c,
        buttons: next.map((type, i) => (c.buttons[i]?.type === type ? c.buttons[i] : emptyCarouselButton(type))),
      })),
    );
  }

  function updateButton(cardIndex: number, buttonIndex: number, patch: Partial<Record<'text' | 'url' | 'phone_number' | 'example', string>>) {
    const card = cards[cardIndex];
    const buttons = card.buttons.map((b, i) => (i === buttonIndex ? ({ ...b, ...patch } as CarouselButton) : b));
    update(cardIndex, { buttons });
  }

  function setCardText(index: number, text: string) {
    const count = extractVariableIndices(text).length;
    const examples = (cards[index].body_examples ?? []).slice(0, count);
    while (examples.length < count) examples.push('');
    update(index, { body_text: text, body_examples: examples });
  }

  async function uploadFile(index: number, file: File) {
    if (!MEDIA_HEADER_SPECS[kind].mimeTypes.includes(file.type)) {
      toast.error(t(kind === 'image' ? 'wrongImage' : 'wrongVideo'));
      return;
    }
    if (file.size > MEDIA_MAX_BYTES_BY_KIND[kind]) {
      toast.error(t('tooLarge', { max: Math.round(MEDIA_MAX_BYTES_BY_KIND[kind] / 1024 / 1024) }));
      return;
    }
    setUploading(index);
    try {
      const { mediaUrl } = await uploadAccountMedia('chat-media', file);
      update(index, { media_url: mediaUrl, header_handle: undefined });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('uploadFailed'));
    } finally {
      setUploading(null);
    }
  }

  const field = 'bg-muted border-border text-foreground placeholder:text-muted-foreground h-8 text-xs';

  return (
    <div className="space-y-4 rounded-lg border border-border p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">{t('mediaKind')}</Label>
          <div className="flex gap-2">
            {(['image', 'video'] as Kind[]).map((k) => (
              <Button
                key={k}
                type="button"
                size="sm"
                variant={kind === k ? 'default' : 'outline'}
                onClick={() => kind !== k && setKind(k)}
                className="h-7 text-xs"
              >
                {k === 'image' ? <ImageIcon className="size-3.5" /> : <Video className="size-3.5" />}
                {t(k)}
              </Button>
            ))}
          </div>
        </div>
        <div className="space-y-1">
          <Label className="text-[11px] text-muted-foreground">{t('cardText')}</Label>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={withText} onChange={(e) => setWithText(e.target.checked)} />
            {t('cardTextToggle', { max: CAROUSEL_LIMITS.cardBodyMaxLength })}
          </label>
        </div>
      </div>

      <div className="space-y-1">
        <Label className="text-[11px] text-muted-foreground">{t('buttonLayout')}</Label>
        <div className="flex flex-wrap items-center gap-2">
          {layout.map((type, i) => (
            <div key={i} className="flex items-center gap-1">
              <select
                value={type}
                onChange={(e) => setLayout(layout.map((x, j) => (j === i ? (e.target.value as ButtonType) : x)))}
                className="h-7 rounded-md border border-border bg-muted px-2 text-xs text-foreground"
              >
                <option value="QUICK_REPLY">{t('quickReply')}</option>
                <option value="URL">{t('url')}</option>
                <option value="PHONE_NUMBER">{t('phone')}</option>
              </select>
              {layout.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-6"
                  onClick={() => setLayout(layout.filter((_, j) => j !== i))}
                  aria-label={t('removeButton')}
                >
                  <X className="size-3" />
                </Button>
              )}
            </div>
          ))}
          {layout.length < CAROUSEL_LIMITS.maxCardButtons && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 text-xs"
              onClick={() => setLayout([...layout, 'URL'])}
            >
              <Plus className="size-3" />
              {t('addButton')}
            </Button>
          )}
        </div>
        <p className="text-[11px] text-muted-foreground">{t('layoutHint')}</p>
      </div>

      <div className="space-y-3">
        {cards.map((card, ci) => (
          <div key={ci} className="space-y-2 rounded-md border border-border bg-card/50 p-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-foreground">{t('card', { n: ci + 1 })}</span>
              {cards.length > CAROUSEL_LIMITS.minCards && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-6 text-muted-foreground hover:text-red-400"
                  onClick={() => onChange(cards.filter((_, i) => i !== ci))}
                  aria-label={t('removeCard')}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-muted">
                {uploading === ci ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
                {t(kind === 'image' ? 'uploadImage' : 'uploadVideo')}
                <input
                  type="file"
                  className="hidden"
                  accept={MEDIA_HEADER_SPECS[kind].mimeTypes.join(',')}
                  disabled={uploading !== null}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void uploadFile(ci, file);
                  }}
                />
              </label>
              <Input
                placeholder={t('mediaUrl')}
                value={card.media_url}
                onChange={(e) => update(ci, { media_url: e.target.value, header_handle: undefined })}
                className={field}
              />
            </div>
            {kind === 'image' && card.media_url && /^https?:\/\//.test(card.media_url) && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={card.media_url} alt="" className="h-20 w-36 rounded object-cover" />
            )}

            {card.body_text !== undefined && (
              <div className="space-y-1">
                <Textarea
                  placeholder={t('cardTextPlaceholder')}
                  value={card.body_text}
                  maxLength={CAROUSEL_LIMITS.cardBodyMaxLength}
                  rows={2}
                  onChange={(e) => setCardText(ci, e.target.value)}
                  className="resize-none border-border bg-muted text-xs text-foreground placeholder:text-muted-foreground"
                />
                {(card.body_examples ?? []).map((val, vi) => (
                  <Input
                    key={vi}
                    placeholder={t('cardSample', { var: `{{${vi + 1}}}` })}
                    value={val}
                    onChange={(e) => {
                      const next = [...(card.body_examples ?? [])];
                      next[vi] = e.target.value;
                      update(ci, { body_examples: next });
                    }}
                    className={field}
                  />
                ))}
              </div>
            )}

            {card.buttons.map((button, bi) => (
              <div key={bi} className="grid gap-1.5 sm:grid-cols-2">
                <Input
                  placeholder={t('buttonText', { n: bi + 1 })}
                  value={button.text}
                  maxLength={TEMPLATE_LIMITS.buttonTextMaxLength}
                  onChange={(e) => updateButton(ci, bi, { text: e.target.value })}
                  className={field}
                />
                {button.type === 'URL' && (
                  <Input
                    placeholder="https://"
                    value={button.url}
                    onChange={(e) => updateButton(ci, bi, { url: e.target.value })}
                    className={field}
                  />
                )}
                {button.type === 'URL' && extractVariableIndices(button.url).length > 0 && (
                  <Input
                    placeholder={t('urlSample')}
                    value={button.example ?? ''}
                    onChange={(e) => updateButton(ci, bi, { example: e.target.value })}
                    className={field}
                  />
                )}
                {button.type === 'PHONE_NUMBER' && (
                  <Input
                    placeholder="+919876543210"
                    value={button.phone_number}
                    onChange={(e) => updateButton(ci, bi, { phone_number: e.target.value })}
                    className={field}
                  />
                )}
              </div>
            ))}
          </div>
        ))}
      </div>

      {cards.length < CAROUSEL_LIMITS.maxCards && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          onClick={() => onChange([...cards, { ...emptyCarouselCard(kind, layout), body_text: withText ? '' : undefined }])}
        >
          <Plus className="size-3" />
          {t('addCard', { n: cards.length, max: CAROUSEL_LIMITS.maxCards })}
        </Button>
      )}
    </div>
  );
}

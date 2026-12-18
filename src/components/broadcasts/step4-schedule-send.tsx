'use client';

import { useEffect, useState } from 'react';
import { useWhatsAppNumbers } from '@/hooks/use-whatsapp-numbers';
import { NumberSelect } from '@/components/whatsapp/number-select';
import { countAudience, type AudienceConfig } from '@/lib/broadcast-audience';
import { phoneCountryOptions } from '@/lib/contacts/phone-country';
import { createClient } from '@/lib/supabase/client';
import { MessageTemplate } from '@/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { ArrowLeft, CalendarClock, Send, Loader2, Users, Save } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useAccountAccess } from '@/components/layout/platform-access-gate';
import { hasFeature } from '@/lib/platform/access';

/** Earliest schedule, so the cron (every ~5 min) has a tick to catch it. */
const MIN_SCHEDULE_LEAD_MS = 5 * 60 * 1000;

/** `datetime-local` min value for "now + lead", in the browser's timezone. */
function localInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

interface Step4Props {
  name: string;
  onNameChange: (name: string) => void;
  template: MessageTemplate;
  audience: AudienceConfig;
  /** Called with an ISO time to schedule, or nothing to send right away. */
  onSend: (scheduledAt?: string) => void;
  onSaveDraft?: () => void;
  onBack: () => void;
  isProcessing: boolean;
  progress: number;
  /** Telesure R5: number to send from (null = main number). */
  numberId?: string | null;
  onNumberChange?: (id: string | null) => void;
}

export function Step4ScheduleSend({
  name,
  onNameChange,
  template,
  audience,
  onSend,
  onSaveDraft,
  onBack,
  isProcessing,
  progress,
  numberId = null,
  onNumberChange,
}: Step4Props) {
  const { numbers } = useWhatsAppNumbers();
  const t = useTranslations('Broadcasts.wizard');
  const locale = useLocale();
  const [showConfirm, setShowConfirm] = useState(false);
  const [estimatedReach, setEstimatedReach] = useState<number>(0);
  const [loadingReach, setLoadingReach] = useState(true);
  const [timing, setTiming] = useState<'now' | 'later'>('now');
  const platformAccess = useAccountAccess();
  // Unknown access (still loading / lookup failed) → don't lock; the
  // database refuses a scheduled insert the plan doesn't allow anyway.
  const schedulingAllowed = !platformAccess || hasFeature(platformAccess, 'scheduling');
  // `datetime-local` value in the browser's timezone, e.g. 2026-12-11T09:30.
  const [scheduleLocal, setScheduleLocal] = useState('');
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const scheduledDate = scheduleLocal ? new Date(scheduleLocal) : null;
  const scheduleValid =
    scheduledDate !== null &&
    !Number.isNaN(scheduledDate.getTime()) &&
    scheduledDate.getTime() >= Date.now() + MIN_SCHEDULE_LEAD_MS;
  const isLater = timing === 'later';
  const canSubmit = name.trim() !== '' && !isProcessing && (!isLater || scheduleValid);
  const scheduledLabel =
    scheduleValid && scheduledDate
      ? scheduledDate.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
      : '';

  useEffect(() => {
    async function calculateReach() {
      setLoadingReach(true);
      try {
        setEstimatedReach((await countAudience(createClient(), audience)) ?? 0);
      } catch {
        setEstimatedReach(0);
      } finally {
        setLoadingReach(false);
      }
    }

    calculateReach();
  }, [audience]);

  const audienceLabel =
    audience.type === 'all'
      ? t('scheduleSend.audienceAll')
      : audience.type === 'tags'
        ? t('scheduleSend.audienceTags')
        : audience.type === 'csv'
          ? t('scheduleSend.audienceCsv')
          : t('scheduleSend.audienceField');

  const countryLabel = audience.countryCode
    ? phoneCountryOptions(locale).find(
        (option) => option.callingCode === audience.countryCode,
      )?.label
    : undefined;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{t('scheduleSend.title')}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t('scheduleSend.subtitle')}
        </p>
      </div>

      {/* Broadcast Name */}
      <div>
        <label className="mb-1.5 block text-sm font-medium text-foreground">{t('scheduleSend.broadcastName')}</label>
        <Input
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder={t('scheduleSend.broadcastNamePlaceholder')}
          className="border-border bg-muted text-foreground placeholder:text-muted-foreground"
        />
      </div>

      {onNumberChange && <NumberSelect numbers={numbers} value={numberId} onChange={onNumberChange} />}

      {/* Summary Card */}
      <div className="rounded-xl border border-border bg-card/50 p-4 space-y-3">
        <p className="text-sm font-medium text-foreground">{t('scheduleSend.summary')}</p>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <p className="text-xs text-muted-foreground">{t('scheduleSend.template')}</p>
            <p className="text-foreground">{template.name}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{t('scheduleSend.audience')}</p>
            <p className="text-foreground">{audienceLabel}</p>
            {countryLabel && (
              <p className="text-xs text-muted-foreground">{countryLabel}</p>
            )}
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{t('scheduleSend.estimatedReach')}</p>
            <div className="flex items-center gap-1.5">
              {loadingReach ? (
                <Loader2 className="h-3 w-3 animate-spin text-primary" />
              ) : (
                <>
                  <Users className="h-3.5 w-3.5 text-primary" />
                  <p className="font-medium text-foreground">{estimatedReach.toLocaleString()}</p>
                </>
              )}
            </div>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{t('scheduleSend.language')}</p>
            <p className="text-foreground">{template.language ?? 'en_US'}</p>
          </div>
        </div>
      </div>

      {/* When to send */}
      <div className="space-y-3">
        <p className="text-sm font-medium text-foreground">{t('scheduleSend.timingLabel')}</p>
        <div role="radiogroup" className="grid gap-3 sm:grid-cols-2">
          {(['now', 'later'] as const).map((option) => {
            const selected = timing === option;
            const Icon = option === 'now' ? Send : CalendarClock;
            // Telesure plan: scheduling is a plan feature.
            const locked = option === 'later' && !schedulingAllowed;
            return (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={isProcessing || locked}
                onClick={() => setTiming(option)}
                className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  selected
                    ? 'border-primary/60 bg-primary/5 ring-2 ring-primary/30'
                    : 'border-border bg-card/50 hover:bg-muted/40'
                }`}
              >
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${selected ? 'text-primary' : 'text-muted-foreground'}`} />
                <span>
                  <span className="block text-sm font-medium text-foreground">
                    {option === 'now' ? t('scheduleSend.sendNowOption') : t('scheduleSend.scheduleOption')}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {option === 'now'
                      ? t('scheduleSend.sendNowOptionDesc')
                      : locked
                        ? 'Not included in your plan. Contact Telesure to upgrade.'
                        : t('scheduleSend.scheduleOptionDesc')}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {isLater && (
          <div>
            <label
              htmlFor="broadcast-schedule-at"
              className="mb-1.5 block text-sm font-medium text-foreground"
            >
              {t('scheduleSend.scheduleAtLabel')}
            </label>
            <Input
              id="broadcast-schedule-at"
              type="datetime-local"
              value={scheduleLocal}
              min={localInputValue(new Date(Date.now() + MIN_SCHEDULE_LEAD_MS))}
              onChange={(e) => setScheduleLocal(e.target.value)}
              className="w-full border-border bg-muted text-foreground sm:w-72"
            />
            <p className="mt-1.5 text-xs text-muted-foreground">
              {t('scheduleSend.scheduleTimezoneHint', { zone: browserZone })}
            </p>
            {scheduleLocal && !scheduleValid && (
              <p className="mt-1 text-xs text-red-400">{t('scheduleSend.scheduleTooSoon')}</p>
            )}
          </div>
        )}
      </div>

      {/* Processing overlay */}
      {isProcessing && (
        <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-primary" />
              <p className="text-sm font-medium text-foreground">
                {isLater ? t('scheduleSend.preparing') : t('scheduleSend.sending')}
              </p>
            </div>
            <span className="text-xs font-medium text-primary">{progress}%</span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-muted">
            <div
              className="h-1.5 rounded-full bg-primary transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
        <Button
          variant="outline"
          onClick={onBack}
          disabled={isProcessing}
          className="border-border text-muted-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          {t('back')}
        </Button>

        <div className="flex items-center gap-2">
          {onSaveDraft && (
            <Button
              variant="outline"
              onClick={onSaveDraft}
              disabled={!name.trim() || isProcessing}
              className="border-border text-muted-foreground hover:bg-muted disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {t('scheduleSend.saveDraft')}
            </Button>
          )}

          <Dialog open={showConfirm} onOpenChange={setShowConfirm}>
          <DialogTrigger
            render={
              <Button
                disabled={!canSubmit}
                className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              />
            }
          >
            {isLater ? <CalendarClock className="h-4 w-4" /> : <Send className="h-4 w-4" />}
            {isLater ? t('scheduleSend.scheduleButton') : t('scheduleSend.sendNow')}
          </DialogTrigger>
          <DialogContent className="border-border bg-popover sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-popover-foreground">
                {isLater ? t('scheduleSend.confirmScheduleTitle') : t('scheduleSend.confirmTitle')}
              </DialogTitle>
              <DialogDescription className="text-muted-foreground">
                {isLater
                  ? t.rich('scheduleSend.confirmScheduleDesc', {
                      count: estimatedReach,
                      template: template.name,
                      date: scheduledLabel,
                      b: (chunks) => (
                        <span className="font-medium text-popover-foreground">{chunks}</span>
                      ),
                    })
                  : t.rich('scheduleSend.confirmDesc', {
                      count: estimatedReach,
                      template: template.name,
                      b: (chunks) => (
                        <span className="font-medium text-popover-foreground">{chunks}</span>
                      ),
                    })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setShowConfirm(false)}
                className="border-border text-muted-foreground"
              >
                {t('cancel')}
              </Button>
              <Button
                onClick={() => {
                  setShowConfirm(false);
                  if (isLater) {
                    // Re-check: the dialog may have stayed open past the time.
                    if (!scheduleValid || !scheduledDate) return;
                    onSend(scheduledDate.toISOString());
                  } else {
                    onSend();
                  }
                }}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {isLater ? <CalendarClock className="h-4 w-4" /> : <Send className="h-4 w-4" />}
                {isLater ? t('scheduleSend.scheduleButton') : t('scheduleSend.sendNow')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        </div>
      </div>
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { Bookmark, Loader2, Lock, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { AudienceConfig } from '@/lib/broadcast-audience';
import {
  deleteSegment,
  isSaveableAudience,
  listSegments,
  saveSegment,
  SEGMENT_NAME_MAX,
  type ContactSegment,
} from '@/lib/segments';

/**
 * Load a saved segment into the audience step, or save the current
 * audience as a new segment. Segments need the plan's retargeting
 * feature; without it the bar shows a lock.
 */
export function SavedSegmentsBar({
  audience,
  onLoad,
  allowed,
}: {
  audience: AudienceConfig;
  onLoad: (audience: AudienceConfig) => void;
  allowed: boolean;
}) {
  const t = useTranslations('Broadcasts.wizard.selectAudience');
  const { user, accountId, canSendMessages } = useAuth();
  const [segments, setSegments] = useState<ContactSegment[] | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    listSegments(createClient())
      .then((rows) => {
        if (!cancelled) setSegments(rows);
      })
      .catch(() => {
        if (!cancelled) setSegments([]);
      });
    return () => {
      cancelled = true;
    };
  }, [allowed]);

  if (!allowed) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-dashed border-border bg-card/30 px-4 py-3 text-xs text-muted-foreground">
        <Lock className="h-3.5 w-3.5" />
        {t('segmentsLocked')}
      </div>
    );
  }

  function pick(id: string) {
    setSelectedId(id);
    const segment = segments?.find((s) => s.id === id);
    if (segment) onLoad(segment.audience);
  }

  async function save() {
    if (!accountId) return;
    setBusy(true);
    try {
      const segment = await saveSegment(createClient(), {
        accountId,
        userId: user?.id ?? null,
        name,
        audience,
      });
      setSegments((prev) =>
        [...(prev ?? []), segment].sort((a, b) => a.name.localeCompare(b.name)),
      );
      setSelectedId(segment.id);
      setNaming(false);
      setName('');
      toast.success(t('segmentSaved'));
    } catch (err) {
      toast.error(t('segmentFailed', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!selectedId) return;
    setBusy(true);
    try {
      await deleteSegment(createClient(), selectedId);
      setSegments((prev) => (prev ?? []).filter((s) => s.id !== selectedId));
      setSelectedId('');
      toast.success(t('segmentDeleted'));
    } catch (err) {
      toast.error(t('segmentFailed', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  }

  const saveable = isSaveableAudience(audience);

  return (
    <div className="space-y-3 rounded-xl border border-border bg-card/50 p-4">
      <div className="flex items-center gap-2">
        <Bookmark className="h-4 w-4 text-primary" />
        <p className="text-sm font-medium text-foreground">{t('segments')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {segments === null ? (
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
        ) : (
          <select
            value={selectedId}
            onChange={(e) => pick(e.target.value)}
            disabled={segments.length === 0}
            className="h-9 min-w-[14rem] flex-1 rounded-lg border border-border bg-muted px-2.5 text-sm text-foreground outline-none focus:border-primary focus:ring-1 focus:ring-primary disabled:opacity-60"
          >
            <option value="">{segments.length === 0 ? t('noSegments') : t('loadSegment')}</option>
            {segments.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        )}
        {selectedId && canSendMessages && (
          <Button type="button" variant="outline" size="sm" onClick={remove} disabled={busy}>
            <Trash2 className="h-3.5 w-3.5" />
            {t('deleteSegment')}
          </Button>
        )}
        {canSendMessages && !naming && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setNaming(true)}
            disabled={!saveable}
            title={saveable ? undefined : t('segmentNotSaveable')}
          >
            <Save className="h-3.5 w-3.5" />
            {t('saveSegment')}
          </Button>
        )}
      </div>
      {naming && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={SEGMENT_NAME_MAX}
            placeholder={t('segmentName')}
            className="h-9 max-w-xs"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') save();
            }}
          />
          <Button type="button" size="sm" onClick={save} disabled={busy || !name.trim()}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            {t('saveSegment')}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setNaming(false)}>
            {t('cancel')}
          </Button>
        </div>
      )}
      {!saveable && audience.type === 'csv' && (
        <p className="text-xs text-muted-foreground">{t('segmentNotSaveable')}</p>
      )}
    </div>
  );
}

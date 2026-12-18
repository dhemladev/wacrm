'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ArrowRightLeft, CheckCircle2, Loader2, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface NumberRow {
  id: string;
  label: string | null;
  display_phone: string | null;
  phone_number_id: string;
  waba_id: string | null;
  is_default: boolean;
}

interface MoveRow {
  id: string;
  old_waba_id: string | null;
  new_waba_id: string;
  templates: { name: string; status: string; error: string | null }[];
  created_at: string;
}

interface CheckResult {
  numbers: {
    config_id: string;
    label: string | null;
    old_phone: string;
    is_default: boolean;
    remove: boolean;
    new_display_phone: string | null;
  }[];
  templatesToCopy: { name: string; language: string }[];
  templatesAlreadyThere: { name: string; language: string }[];
  formsToRepublish: number;
  adsToReconnect: boolean;
}

interface RunResult {
  templates: { name: string; language: string; status: string; error: string | null }[];
  numbers: { config_id: string; registration_error: string | null }[];
}

/**
 * Telesure R6: move every number to a new WhatsApp Business Account
 * (e.g. a new INR-billed WABA), keeping contacts and chat history.
 * `endpoint` is /api/whatsapp/move for owners, or the Telesure admin
 * route for a client.
 */
export function WabaMoveCard({ endpoint = '/api/whatsapp/move' }: { endpoint?: string }) {
  const t = useTranslations('Settings.whatsapp.move');
  const [numbers, setNumbers] = useState<NumberRow[] | null>(null);
  const [moves, setMoves] = useState<MoveRow[]>([]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ waba_id: '', access_token: '', pin: '' });
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);
  const [busy, setBusy] = useState<'check' | 'run' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(endpoint, { cache: 'no-store' });
    if (!res.ok) {
      setNumbers([]);
      return;
    }
    const data = await res.json();
    setNumbers(data.numbers ?? []);
    setMoves(data.moves ?? []);
  }, [endpoint]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (alive) await load();
    })();
    return () => {
      alive = false;
    };
  }, [load]);

  function body(mode: 'check' | 'run') {
    return JSON.stringify({
      mode,
      confirm: mode === 'run',
      waba_id: form.waba_id,
      access_token: form.access_token,
      pin: form.pin || null,
      numbers: (numbers ?? []).map((n) => ({ config_id: n.id, phone_number_id: mapping[n.id]?.trim() || null })),
    });
  }

  async function submit(mode: 'check' | 'run') {
    setBusy(mode);
    setError(null);
    const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body(mode) });
    const data = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) {
      setError(data.error || t('failed'));
      if (mode === 'run') setCheck(null);
      return;
    }
    if (mode === 'check') setCheck(data.check);
    else {
      setResult({ templates: data.templates ?? [], numbers: data.numbers ?? [] });
      setCheck(null);
      toast.success(t('done'));
      await load();
    }
  }

  if (numbers === null || numbers.length === 0) return null;

  const copied = result?.templates.filter((x) => !x.error) ?? [];
  const failed = result?.templates.filter((x) => x.error) ?? [];
  const regFailed = result?.numbers.filter((n) => n.registration_error) ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <ArrowRightLeft className="size-4 text-primary" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {result && (
          <div className="space-y-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-3">
            <p className="flex items-center gap-2 text-emerald-400">
              <CheckCircle2 className="size-4" />
              {t('movedSummary', { copied: copied.length, failed: failed.length })}
            </p>
            {failed.length > 0 && (
              <ul className="list-disc pl-5 text-xs text-muted-foreground">
                {failed.map((f) => (
                  <li key={f.name + f.language}>
                    {f.name} ({f.language}): {f.error}
                  </li>
                ))}
              </ul>
            )}
            {regFailed.length > 0 && <p className="text-xs text-amber-300">{t('registrationFailed')}</p>}
            <p className="text-xs text-muted-foreground">{t('afterChecklist')}</p>
          </div>
        )}

        {!open ? (
          <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
            {t('start')}
          </Button>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">{t('help')}</p>
            <Input value={form.waba_id} onChange={(e) => setForm({ ...form, waba_id: e.target.value })} placeholder={t('wabaPlaceholder')} inputMode="numeric" />
            <Input
              type="password"
              value={form.access_token}
              onChange={(e) => setForm({ ...form, access_token: e.target.value })}
              placeholder={t('tokenPlaceholder')}
              autoComplete="off"
            />
            <div className="space-y-2">
              <p className="font-medium text-foreground">{t('mapTitle')}</p>
              {numbers.map((n) => (
                <div key={n.id} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-40 text-muted-foreground">
                    {(n.label ? `${n.label} · ` : '') + (n.display_phone || n.phone_number_id)}
                    {n.is_default ? ` (${t('main')})` : ''}
                  </span>
                  <span aria-hidden>→</span>
                  <Input
                    value={mapping[n.id] ?? ''}
                    onChange={(e) => setMapping({ ...mapping, [n.id]: e.target.value })}
                    placeholder={n.is_default ? t('newPhoneIdRequired') : t('newPhoneIdOrRemove')}
                    inputMode="numeric"
                    className="w-56"
                  />
                </div>
              ))}
            </div>
            <Input
              value={form.pin}
              onChange={(e) => setForm({ ...form, pin: e.target.value })}
              placeholder={t('pinPlaceholder')}
              inputMode="numeric"
              maxLength={6}
            />
            {error && (
              <p className="flex items-start gap-2 text-red-400">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                {error}
              </p>
            )}

            {check ? (
              <div className="space-y-2 rounded-md border border-border p-3">
                <p className="font-medium text-foreground">{t('previewTitle')}</p>
                <ul className="space-y-1 text-xs">
                  {check.numbers.map((n) => (
                    <li key={n.config_id}>
                      {(n.label ? `${n.label} · ` : '') + n.old_phone} →{' '}
                      {n.remove ? <span className="text-amber-300">{t('willRemove')}</span> : n.new_display_phone}
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted-foreground">
                  {t('previewTemplates', { copy: check.templatesToCopy.length, there: check.templatesAlreadyThere.length })}
                </p>
                {check.formsToRepublish > 0 && <p className="text-xs text-amber-300">{t('previewForms', { count: check.formsToRepublish })}</p>}
                {check.adsToReconnect && <p className="text-xs text-amber-300">{t('previewAds')}</p>}
                <p className="text-xs text-amber-300">{t('previewCustomers')}</p>
                <div className="flex gap-2 pt-1">
                  <Button onClick={() => void submit('run')} disabled={busy !== null}>
                    {busy === 'run' && <Loader2 className="size-4 animate-spin" />}
                    {busy === 'run' ? t('moving') : t('confirmMove')}
                  </Button>
                  <Button variant="ghost" onClick={() => setCheck(null)} disabled={busy !== null}>
                    {t('back')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button onClick={() => void submit('check')} disabled={busy !== null || !form.waba_id || !form.access_token}>
                  {busy === 'check' && <Loader2 className="size-4 animate-spin" />}
                  {t('check')}
                </Button>
                <Button variant="ghost" onClick={() => setOpen(false)}>
                  {t('cancel')}
                </Button>
              </div>
            )}
          </div>
        )}

        {moves.length > 0 && (
          <div className="border-t border-border pt-3 text-xs text-muted-foreground">
            <p className="mb-1 font-medium text-foreground">{t('history')}</p>
            {moves.map((m) => (
              <p key={m.id}>
                {new Date(m.created_at).toLocaleString()} · {m.old_waba_id ?? '?'} → {m.new_waba_id} ·{' '}
                {t('historyTemplates', { count: m.templates.length })}
              </p>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

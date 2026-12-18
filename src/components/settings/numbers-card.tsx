'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Loader2, Phone, Plus, Star, Trash2 } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface NumberRow {
  id: string;
  label: string | null;
  display_phone: string | null;
  phone_number_id: string;
  status: string | null;
  is_default: boolean;
  last_registration_error: string | null;
  open_chats: number;
}

/** Telesure R5: several numbers from the same WhatsApp Business Account. */
export function NumbersCard() {
  const t = useTranslations('Settings.whatsapp.numbers');
  const { canEditSettings } = useAuth();
  const [rows, setRows] = useState<NumberRow[] | null>(null);
  const [limit, setLimit] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ phone_number_id: '', label: '', pin: '' });
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/whatsapp/numbers', { cache: 'no-store' });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      setRows(data.numbers ?? []);
      setLimit(typeof data.limit === 'number' ? data.limit : null);
    } else setRows([]);
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (alive) await load();
    })();
    return () => {
      alive = false;
    };
  }, [load]);

  async function call(url: string, init: RequestInit, key: string, ok: string) {
    setBusy(key);
    const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json' } });
    const data = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) {
      toast.error(data.error || t('failed'));
      return false;
    }
    if (data.registration_error) toast.warning(t('addedNotRegistered', { reason: data.registration_error }));
    else toast.success(ok);
    await load();
    return true;
  }

  async function add() {
    const done = await call('/api/whatsapp/numbers', { method: 'POST', body: JSON.stringify(form) }, 'add', t('added'));
    if (done) {
      setAdding(false);
      setForm({ phone_number_id: '', label: '', pin: '' });
    }
  }

  async function rename(row: NumberRow) {
    const label = window.prompt(t('renamePrompt'), row.label ?? '');
    if (label === null) return;
    await call(`/api/whatsapp/numbers/${row.id}`, { method: 'PATCH', body: JSON.stringify({ label }) }, row.id, t('saved'));
  }

  async function makeMain(row: NumberRow) {
    if (!window.confirm(t('confirmMain'))) return;
    await call(`/api/whatsapp/numbers/${row.id}`, { method: 'PATCH', body: JSON.stringify({ make_default: true }) }, row.id, t('saved'));
  }

  async function remove(row: NumberRow) {
    if (!window.confirm(t('confirmRemove', { chats: row.open_chats }))) return;
    await call(`/api/whatsapp/numbers/${row.id}`, { method: 'DELETE' }, row.id, t('removed'));
  }

  const atLimit = limit !== null && (rows?.length ?? 0) >= limit;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <Phone className="size-4 text-primary" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {rows === null ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="truncate text-foreground">
                    {r.label || t('unnamed')} · {r.display_phone || r.phone_number_id}
                    {r.is_default && <span className="ml-2 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">{t('main')}</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {r.status === 'connected' ? t('connected') : t('notLive')} · {t('openChats', { count: r.open_chats })}
                    {r.last_registration_error ? ` · ${r.last_registration_error}` : ''}
                  </p>
                </div>
                {canEditSettings && (
                  <div className="flex items-center gap-1">
                    <Button size="sm" variant="ghost" onClick={() => void rename(r)} disabled={busy === r.id}>
                      {t('rename')}
                    </Button>
                    {!r.is_default && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => void makeMain(r)} disabled={busy === r.id}>
                          <Star className="size-3.5" />
                          {t('makeMain')}
                        </Button>
                        <Button size="icon" variant="ghost" onClick={() => void remove(r)} disabled={busy === r.id} aria-label={t('remove')}>
                          <Trash2 className="size-3.5" />
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        {canEditSettings &&
          (adding ? (
            <div className="space-y-2 rounded-md border border-border p-3">
              <p className="text-xs text-muted-foreground">{t('addHelp')}</p>
              <Input
                value={form.phone_number_id}
                onChange={(e) => setForm({ ...form, phone_number_id: e.target.value })}
                placeholder={t('phoneIdPlaceholder')}
                inputMode="numeric"
              />
              <Input value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} placeholder={t('labelPlaceholder')} maxLength={40} />
              <Input
                value={form.pin}
                onChange={(e) => setForm({ ...form, pin: e.target.value })}
                placeholder={t('pinPlaceholder')}
                inputMode="numeric"
                maxLength={6}
              />
              <div className="flex gap-2">
                <Button onClick={() => void add()} disabled={busy === 'add' || !form.phone_number_id.trim()}>
                  {busy === 'add' && <Loader2 className="size-4 animate-spin" />}
                  {t('add')}
                </Button>
                <Button variant="ghost" onClick={() => setAdding(false)}>
                  {t('cancel')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" variant="outline" onClick={() => setAdding(true)} disabled={atLimit}>
                <Plus className="size-4" />
                {t('addNumber')}
              </Button>
              {limit !== null && (
                <span className="text-xs text-muted-foreground">
                  {atLimit ? t('atLimit', { limit }) : t('limit', { used: rows?.length ?? 0, limit })}
                </span>
              )}
            </div>
          ))}
      </CardContent>
    </Card>
  );
}

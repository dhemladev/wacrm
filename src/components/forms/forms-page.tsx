'use client';

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ClipboardList,
  Download,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import {
  FORM_CATEGORIES,
  FORM_FIELD_TYPES,
  FORM_LIMITS,
  coerceFields,
  fieldIdFromLabel,
  hasOptions,
  labelLimit,
  validateForm,
  type FormCategory,
  type FormField,
  type FormFieldType,
  type FormIssue,
} from '@/lib/forms/form-schema';

const SELECT =
  'h-9 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground focus:border-primary focus:outline-none';

interface FormRecord {
  id: string;
  name: string;
  category: FormCategory;
  title: string;
  intro: string;
  submit_label: string;
  fields: FormField[];
  status: 'draft' | 'published' | 'deprecated';
  validation_errors: string[] | null;
  last_error: string | null;
  published_at: string | null;
  updated_at: string;
}

interface Draft {
  id?: string;
  name: string;
  category: FormCategory;
  title: string;
  intro: string;
  submit_label: string;
  fields: FormField[];
}

function blankDraft(): Draft {
  return {
    name: '',
    category: 'LEAD_GENERATION',
    title: '',
    intro: '',
    submit_label: 'Submit',
    fields: [
      { id: 'full_name', type: 'text', label: 'Your name', required: true, saveTo: 'name' },
      { id: 'email', type: 'email', label: 'Email', required: false, saveTo: 'email' },
    ],
  };
}

export function FormsPage() {
  const t = useTranslations('Forms');
  const { canEditSettings } = useAuth();
  const [forms, setForms] = useState<FormRecord[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [editing, setEditing] = useState<Draft | null>(null);
  const [viewing, setViewing] = useState<FormRecord | null>(null);

  async function load() {
    const supabase = createClient();
    const [{ data }, { data: responses }] = await Promise.all([
      supabase.from('whatsapp_forms').select('*').order('created_at', { ascending: false }),
      supabase.from('form_responses').select('form_id').limit(10000),
    ]);
    const c: Record<string, number> = {};
    for (const r of (responses ?? []) as { form_id: string }[]) c[r.form_id] = (c[r.form_id] ?? 0) + 1;
    setCounts(c);
    setForms(((data ?? []) as FormRecord[]).map((f) => ({ ...f, fields: coerceFields(f.fields) })));
  }

  useEffect(() => {
    let alive = true;
    const supabase = createClient();
    Promise.all([
      supabase.from('whatsapp_forms').select('*').order('created_at', { ascending: false }),
      supabase.from('form_responses').select('form_id').limit(10000),
    ]).then(([{ data }, { data: responses }]) => {
      if (!alive) return;
      const c: Record<string, number> = {};
      for (const r of (responses ?? []) as { form_id: string }[]) c[r.form_id] = (c[r.form_id] ?? 0) + 1;
      setCounts(c);
      setForms(((data ?? []) as FormRecord[]).map((f) => ({ ...f, fields: coerceFields(f.fields) })));
    });
    return () => {
      alive = false;
    };
  }, []);

  if (editing) {
    return (
      <FormEditor
        draft={editing}
        existing={forms?.find((f) => f.id === editing.id) ?? null}
        onClose={() => {
          setEditing(null);
          void load();
        }}
      />
    );
  }
  if (viewing) {
    return <FormResponses form={viewing} onClose={() => setViewing(null)} />;
  }

  async function remove(form: FormRecord) {
    if (!window.confirm(t('confirmDelete', { name: form.name, count: counts[form.id] ?? 0 }))) return;
    const res = await fetch(`/api/forms/${form.id}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      toast.error(data.error ?? t('deleteFailed'));
      return;
    }
    toast.success(t('deleted'));
    void load();
  }

  return (
    <div className="space-y-6 p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">{t('title')}</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t('subtitle')}</p>
        </div>
        {canEditSettings && (
          <Button onClick={() => setEditing(blankDraft())}>
            <Plus className="h-4 w-4" />
            {t('newForm')}
          </Button>
        )}
      </header>

      {forms === null ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : forms.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-12 text-center">
            <ClipboardList className="h-10 w-10 text-muted-foreground" />
            <p className="font-medium text-foreground">{t('emptyTitle')}</p>
            <p className="max-w-md text-sm text-muted-foreground">{t('emptyBody')}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {forms.map((f) => (
            <Card key={f.id}>
              <CardContent className="space-y-3 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-foreground">{f.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {t('questions', { count: f.fields.length })} · {t(`categories.${f.category}`)}
                    </p>
                  </div>
                  <StatusPill status={f.status} />
                </div>
                {f.last_error && (
                  <p className="flex gap-1.5 text-xs text-red-400">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="line-clamp-3">{f.last_error}</span>
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => setViewing(f)}>
                    {t('responsesCount', { count: counts[f.id] ?? 0 })}
                  </Button>
                  {canEditSettings && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => setEditing({ ...f })}>
                        <Pencil className="h-3.5 w-3.5" />
                        {t('edit')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-muted-foreground hover:text-red-400"
                        onClick={() => void remove(f)}
                        aria-label={t('delete')}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <CardContent className="space-y-1 p-4 text-sm text-muted-foreground">
          <p className="font-medium text-foreground">{t('howTitle')}</p>
          <p>{t('how1')}</p>
          <p>{t('how2')}</p>
          <p>{t('how3')}</p>
        </CardContent>
      </Card>
    </div>
  );
}

function StatusPill({ status }: { status: FormRecord['status'] }) {
  const t = useTranslations('Forms');
  const cls =
    status === 'published'
      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
      : status === 'deprecated'
        ? 'border-slate-500/30 bg-slate-500/10 text-muted-foreground'
        : 'border-amber-500/30 bg-amber-500/10 text-amber-400';
  return <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] ${cls}`}>{t(`status.${status}`)}</span>;
}

// ── Editor ─────────────────────────────────────────────────

function FormEditor({
  draft: initial,
  existing,
  onClose,
}: {
  draft: Draft;
  existing: FormRecord | null;
  onClose: () => void;
}) {
  const t = useTranslations('Forms');
  const [draft, setDraft] = useState<Draft>(initial);
  const [saving, setSaving] = useState<'save' | 'publish' | null>(null);
  const [serverError, setServerError] = useState<string | null>(existing?.last_error ?? null);
  const [customFields, setCustomFields] = useState<{ id: string; field_name: string }[]>([]);
  const issues = useMemo(() => validateForm(draft), [draft]);
  const published = existing?.status === 'published';

  useEffect(() => {
    let alive = true;
    createClient()
      .from('custom_fields')
      .select('id, field_name')
      .order('field_name')
      .then(({ data }) => {
        if (alive) setCustomFields((data as { id: string; field_name: string }[] | null) ?? []);
      });
    return () => {
      alive = false;
    };
  }, []);

  const issueText = (i: FormIssue) =>
    i.field ? t('issueAt', { n: i.field, text: t(`issues.${i.code}`, { max: i.max ?? 0 }) }) : t(`issues.${i.code}`, { max: i.max ?? 0 });

  function patchField(index: number, patch: Partial<FormField>) {
    setDraft((d) => ({ ...d, fields: d.fields.map((f, i) => (i === index ? { ...f, ...patch } : f)) }));
  }

  function setLabel(index: number, label: string) {
    setDraft((d) => {
      const field = d.fields[index];
      // New questions follow their label; saved ones keep their id so
      // existing responses and automations still match.
      const keepId = Boolean(initial.id) && initial.fields.some((f) => f.id === field.id);
      const id = keepId
        ? field.id
        : fieldIdFromLabel(label || 'question', d.fields.filter((_, i) => i !== index).map((f) => f.id));
      return { ...d, fields: d.fields.map((f, i) => (i === index ? { ...f, label, id } : f)) };
    });
  }

  function setType(index: number, type: FormFieldType) {
    const f = draft.fields[index];
    patchField(index, {
      type,
      options: hasOptions(type) ? (f.options?.length ? f.options : ['Option 1', 'Option 2']) : undefined,
      saveTo:
        f.saveTo === 'name' && type !== 'text' ? null : f.saveTo === 'email' && type !== 'email' ? null : f.saveTo,
    });
  }

  function addField() {
    setDraft((d) => ({
      ...d,
      fields: [
        ...d.fields,
        { id: fieldIdFromLabel('question', d.fields.map((f) => f.id)), type: 'text', label: '', required: false },
      ],
    }));
  }

  function move(index: number, by: number) {
    setDraft((d) => {
      const next = [...d.fields];
      const [item] = next.splice(index, 1);
      next.splice(index + by, 0, item);
      return { ...d, fields: next };
    });
  }

  async function save(andPublish: boolean) {
    setSaving(andPublish ? 'publish' : 'save');
    setServerError(null);
    try {
      const body = JSON.stringify(draft);
      const res = draft.id
        ? await fetch(`/api/forms/${draft.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body })
        : await fetch('/api/forms', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? t('saveFailed'));
      const id = data.form?.id ?? draft.id;
      setDraft((d) => ({ ...d, id }));
      if (andPublish && !published) {
        const pub = await fetch(`/api/forms/${id}/publish`, { method: 'POST' });
        const pd = await pub.json().catch(() => ({}));
        if (!pub.ok) throw new Error(pd.error ?? t('publishFailed'));
        toast.success(t('publishedToast'));
      } else {
        toast.success(published ? t('republishedToast') : t('savedToast'));
      }
      onClose();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('back')}>
            <X className="h-4 w-4" />
          </Button>
          <h1 className="text-xl font-semibold text-foreground">{draft.id ? t('editTitle') : t('newForm')}</h1>
          {existing && <StatusPill status={existing.status} />}
        </div>
        <div className="flex gap-2">
          {!published && (
            <Button variant="outline" disabled={saving !== null || issues.length > 0} onClick={() => void save(false)}>
              {saving === 'save' && <Loader2 className="h-4 w-4 animate-spin" />}
              {t('saveDraft')}
            </Button>
          )}
          <Button disabled={saving !== null || issues.length > 0} onClick={() => void save(true)}>
            {saving === 'publish' && <Loader2 className="h-4 w-4 animate-spin" />}
            {published ? t('saveAndRepublish') : t('saveAndPublish')}
          </Button>
        </div>
      </header>

      {serverError && (
        <div role="alert" className="flex gap-2 rounded-md border border-red-700/40 bg-red-950/30 p-3 text-sm text-red-300">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p>{serverError}</p>
            {(existing?.validation_errors ?? []).length > 0 && (
              <ul className="mt-1 list-disc pl-4 text-xs">
                {existing!.validation_errors!.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <Card>
            <CardContent className="grid gap-4 p-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t('fields.name')}</Label>
                <Input
                  value={draft.name}
                  maxLength={FORM_LIMITS.nameMax}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder={t('fields.namePlaceholder')}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('fields.category')}</Label>
                <select
                  value={draft.category}
                  onChange={(e) => setDraft({ ...draft, category: e.target.value as FormCategory })}
                  className={SELECT}
                >
                  {FORM_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {t(`categories.${c}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label>{t('fields.title')}</Label>
                <Input
                  value={draft.title}
                  maxLength={FORM_LIMITS.titleMax}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  placeholder={draft.name || t('fields.titlePlaceholder')}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t('fields.submit')}</Label>
                <Input
                  value={draft.submit_label}
                  maxLength={FORM_LIMITS.submitMax}
                  onChange={(e) => setDraft({ ...draft, submit_label: e.target.value })}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label>{t('fields.intro')}</Label>
                <Textarea
                  value={draft.intro}
                  maxLength={FORM_LIMITS.introMax}
                  onChange={(e) => setDraft({ ...draft, intro: e.target.value })}
                  placeholder={t('fields.introPlaceholder')}
                />
              </div>
            </CardContent>
          </Card>

          {draft.fields.map((f, i) => (
            <Card key={i}>
              <CardContent className="space-y-3 p-4">
                <div className="flex items-center gap-2">
                  <span className="w-6 text-xs text-muted-foreground">{i + 1}.</span>
                  <select
                    value={f.type}
                    onChange={(e) => setType(i, e.target.value as FormFieldType)}
                    className={`${SELECT} w-44`}
                  >
                    {FORM_FIELD_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {t(`types.${type}`)}
                      </option>
                    ))}
                  </select>
                  <div className="ml-auto flex items-center gap-1">
                    <label className="mr-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Switch checked={f.required} onCheckedChange={(v) => patchField(i, { required: v })} />
                      {t('required')}
                    </label>
                    <Button size="icon" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('moveUp')}>
                      <ArrowUp className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={i === draft.fields.length - 1}
                      onClick={() => move(i, 1)}
                      aria-label={t('moveDown')}
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="hover:text-red-400"
                      onClick={() => setDraft((d) => ({ ...d, fields: d.fields.filter((_, j) => j !== i) }))}
                      aria-label={t('removeQuestion')}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Input
                      value={f.label}
                      maxLength={labelLimit(f.type)}
                      onChange={(e) => setLabel(i, e.target.value)}
                      placeholder={f.type === 'optin' ? t('optinPlaceholder') : t('labelPlaceholder')}
                    />
                    <p className="text-[11px] text-muted-foreground">
                      {f.label.length}/{labelLimit(f.type)} · <span className="font-mono">{`{{vars.${f.id}}}`}</span>
                    </p>
                  </div>
                  {f.type !== 'optin' && !hasOptions(f.type) && (
                    <Input
                      value={f.helper ?? ''}
                      maxLength={FORM_LIMITS.helperMax}
                      onChange={(e) => patchField(i, { helper: e.target.value })}
                      placeholder={t('helperPlaceholder')}
                    />
                  )}
                </div>
                {hasOptions(f.type) && (
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">{t('optionsLabel')}</Label>
                    <Textarea
                      value={(f.options ?? []).join('\n')}
                      onChange={(e) => patchField(i, { options: e.target.value.split('\n').slice(0, FORM_LIMITS.maxOptions) })}
                      rows={Math.min(8, Math.max(3, (f.options ?? []).length))}
                    />
                    <p className="text-[11px] text-muted-foreground">
                      {t('optionsHint', { max: FORM_LIMITS.maxOptions, len: FORM_LIMITS.optionMax })}
                    </p>
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <Label className="shrink-0 text-xs text-muted-foreground">{t('saveTo')}</Label>
                  <select
                    value={f.saveTo ?? ''}
                    onChange={(e) => patchField(i, { saveTo: (e.target.value || null) as FormField['saveTo'] })}
                    className={`${SELECT} h-8 text-xs`}
                  >
                    <option value="">{t('saveToNone')}</option>
                    {f.type === 'text' && <option value="name">{t('saveToName')}</option>}
                    {f.type === 'email' && <option value="email">{t('saveToEmail')}</option>}
                    {customFields.map((c) => (
                      <option key={c.id} value={`custom:${c.id}`}>
                        {t('saveToCustom', { name: c.field_name })}
                      </option>
                    ))}
                  </select>
                </div>
              </CardContent>
            </Card>
          ))}

          <Button variant="outline" onClick={addField} disabled={draft.fields.length >= FORM_LIMITS.maxFields}>
            <Plus className="h-4 w-4" />
            {t('addQuestion')}
          </Button>

          {issues.length > 0 && (
            <ul className="space-y-1 rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-300">
              {issues.slice(0, 8).map((i, n) => (
                <li key={n}>• {issueText(i)}</li>
              ))}
            </ul>
          )}
          {published && <p className="text-xs text-muted-foreground">{t('republishNote')}</p>}
        </div>

        <PhonePreview draft={draft} />
      </div>
    </div>
  );
}

function PhonePreview({ draft }: { draft: Draft }) {
  const t = useTranslations('Forms');
  return (
    <div className="lg:sticky lg:top-4 lg:self-start">
      <p className="mb-2 text-xs font-medium text-muted-foreground">{t('preview')}</p>
      <div className="overflow-hidden rounded-[2rem] border-4 border-border bg-background shadow-lg">
        <div className="border-b border-border bg-muted px-4 py-3 text-center text-sm font-medium text-foreground">
          {draft.title || draft.name || t('fields.titlePlaceholder')}
        </div>
        <div className="max-h-[520px] space-y-4 overflow-y-auto p-4">
          {draft.intro && <p className="whitespace-pre-wrap text-sm text-foreground">{draft.intro}</p>}
          {draft.fields.map((f, i) => (
            <div key={i} className="space-y-1.5">
              {f.type === 'optin' ? (
                <label className="flex items-start gap-2 text-sm text-foreground">
                  <span className="mt-0.5 h-4 w-4 shrink-0 rounded border border-border" />
                  {f.label || t('optinPlaceholder')}
                </label>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">
                    {f.label || t('labelPlaceholder')}
                    {!f.required && <span> · {t('optional')}</span>}
                  </p>
                  {hasOptions(f.type) && f.type !== 'dropdown' ? (
                    <div className="space-y-1.5">
                      {(f.options ?? []).filter(Boolean).map((o) => (
                        <div key={o} className="flex items-center gap-2 text-sm text-foreground">
                          <span
                            className={`h-4 w-4 shrink-0 border border-border ${f.type === 'radio' ? 'rounded-full' : 'rounded'}`}
                          />
                          {o}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div
                      className={`rounded-md border border-border bg-muted px-3 text-sm text-muted-foreground ${
                        f.type === 'paragraph' ? 'h-16 py-2' : 'py-2'
                      }`}
                    >
                      {f.type === 'dropdown' ? `${t('choose')} ▾` : f.type === 'date' ? 'dd/mm/yyyy' : f.helper || ''}
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
        <div className="border-t border-border p-3">
          <div className="rounded-full bg-emerald-600 py-2 text-center text-sm font-medium text-white">
            {draft.submit_label || 'Submit'}
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Responses ───────────────────────────────────────────────

interface ResponseRow {
  id: string;
  created_at: string;
  answers: Record<string, unknown>;
  contact: { name: string | null; phone: string | null } | null;
}

function FormResponses({ form, onClose }: { form: FormRecord; onClose: () => void }) {
  const t = useTranslations('Forms');
  const [rows, setRows] = useState<ResponseRow[] | null>(null);

  useEffect(() => {
    let alive = true;
    createClient()
      .from('form_responses')
      .select('id, created_at, answers, contact:contacts_safe(name, phone)')
      .eq('form_id', form.id)
      .order('created_at', { ascending: false })
      .limit(500)
      .then(({ data }) => {
        if (alive) setRows((data as unknown as ResponseRow[] | null) ?? []);
      });
    return () => {
      alive = false;
    };
  }, [form.id]);

  const show = (v: unknown) =>
    Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? t('yes') : t('no')) : String(v ?? '');

  return (
    <div className="space-y-6 p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('back')}>
            <X className="h-4 w-4" />
          </Button>
          <h1 className="text-xl font-semibold text-foreground">{t('responsesTitle', { name: form.name })}</h1>
        </div>
        <a href={`/api/forms/${form.id}/responses`} download>
          <Button variant="outline">
            <Download className="h-4 w-4" />
            {t('downloadCsv')}
          </Button>
        </a>
      </header>
      {rows === null ? (
        <div className="flex justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noResponses')}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">{t('submitted')}</th>
                <th className="px-3 py-2 font-medium">{t('contact')}</th>
                {form.fields.map((f) => (
                  <th key={f.id} className="px-3 py-2 font-medium">
                    {f.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                    {new Date(r.created_at).toLocaleString()}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-foreground">
                    {r.contact?.name || r.contact?.phone || '—'}
                  </td>
                  {form.fields.map((f) => (
                    <td key={f.id} className="px-3 py-2 text-foreground">
                      {show(r.answers?.[f.id])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

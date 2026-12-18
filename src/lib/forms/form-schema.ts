// ============================================================
// WhatsApp Forms (Telesure R4 M1): pure helpers, no I/O.
//
// A form is a list of questions built in WACRM. It is published to
// Meta as a one-screen, endpoint-less WhatsApp Flow (Flow JSON 7.3,
// no Form wrapper: optional since 4.0). The customer's answers come
// back on the messages webhook as `interactive.nfm_reply.response_json`,
// which carries our `flow_token` (Meta sends no flow id), so the token
// is how a reply finds its form.
// ============================================================

export const FLOW_JSON_VERSION = '7.3';
export const FLOW_MESSAGE_VERSION = '3';
export const FORM_SCREEN_ID = 'FORM';

export const FORM_FIELD_TYPES = [
  'text',
  'email',
  'phone',
  'number',
  'paragraph',
  'dropdown',
  'radio',
  'checkbox',
  'date',
  'optin',
] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

export const FORM_CATEGORIES = [
  'LEAD_GENERATION',
  'APPOINTMENT_BOOKING',
  'CONTACT_US',
  'CUSTOMER_SUPPORT',
  'SURVEY',
  'SIGN_UP',
  'OTHER',
] as const;
export type FormCategory = (typeof FORM_CATEGORIES)[number];

/** Where an answer is also saved on the contact. */
export type FormSaveTo = 'name' | 'email' | `custom:${string}`;

export interface FormField {
  /** Stable key: Flow component `name`, response key and `{{vars.<id>}}`. */
  id: string;
  type: FormFieldType;
  label: string;
  required: boolean;
  /** dropdown / radio / checkbox choices. */
  options?: string[];
  helper?: string;
  saveTo?: FormSaveTo | null;
}

export interface FormDefinition {
  name: string;
  title: string;
  intro: string;
  submit_label: string;
  fields: FormField[];
}

/** Meta's component limits (Flow JSON reference, Dec 2026). */
export const FORM_LIMITS = {
  maxFields: 20,
  /** TextInput / TextArea / Dropdown labels. */
  labelMax: 20,
  /** RadioButtonsGroup / CheckboxGroup labels (Meta allows 30 here). */
  choiceLabelMax: 30,
  dateLabelMax: 40,
  /** OptIn shows its label as the consent sentence. */
  optinLabelMax: 120,
  helperMax: 80,
  optionMax: 30,
  maxOptions: 20,
  maxOptins: 5,
  titleMax: 30,
  introMax: 1000,
  submitMax: 35,
  nameMax: 100,
} as const;

const FIELD_ID = /^[a-z][a-z0-9_]{0,29}$/;
const CHOICE_TYPES: FormFieldType[] = ['dropdown', 'radio', 'checkbox'];

export function hasOptions(type: FormFieldType): boolean {
  return CHOICE_TYPES.includes(type);
}

export function labelLimit(type: FormFieldType): number {
  if (type === 'date') return FORM_LIMITS.dateLabelMax;
  if (type === 'optin') return FORM_LIMITS.optinLabelMax;
  if (type === 'radio' || type === 'checkbox') return FORM_LIMITS.choiceLabelMax;
  return FORM_LIMITS.labelMax;
}

/** "Your city?" → "your_city", unique among `taken`. */
export function fieldIdFromLabel(label: string, taken: string[]): string {
  let base = label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  if (!/^[a-z]/.test(base)) base = `q_${base}`.replace(/_+$/, '');
  if (base === 'q') base = 'question';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}_${n}`;
  return id;
}

export interface FormIssue {
  code:
    | 'nameRequired'
    | 'nameTooLong'
    | 'titleTooLong'
    | 'introTooLong'
    | 'submitRequired'
    | 'submitTooLong'
    | 'noFields'
    | 'tooManyFields'
    | 'tooManyOptins'
    | 'labelRequired'
    | 'labelTooLong'
    | 'helperTooLong'
    | 'badFieldId'
    | 'duplicateFieldId'
    | 'needsOptions'
    | 'tooManyOptions'
    | 'optionEmpty'
    | 'optionTooLong'
    | 'duplicateOption'
    | 'badSaveTo';
  /** 1-based question number, when the issue is about one question. */
  field?: number;
  max?: number;
}

/** Everything Meta would refuse, found before we call Meta. */
export function validateForm(form: FormDefinition): FormIssue[] {
  const issues: FormIssue[] = [];
  const name = form.name?.trim() ?? '';
  if (!name) issues.push({ code: 'nameRequired' });
  if (name.length > FORM_LIMITS.nameMax) issues.push({ code: 'nameTooLong', max: FORM_LIMITS.nameMax });
  if ((form.title ?? '').length > FORM_LIMITS.titleMax) issues.push({ code: 'titleTooLong', max: FORM_LIMITS.titleMax });
  if ((form.intro ?? '').length > FORM_LIMITS.introMax) issues.push({ code: 'introTooLong', max: FORM_LIMITS.introMax });
  const submit = form.submit_label?.trim() ?? '';
  if (!submit) issues.push({ code: 'submitRequired' });
  if (submit.length > FORM_LIMITS.submitMax) issues.push({ code: 'submitTooLong', max: FORM_LIMITS.submitMax });

  const fields = Array.isArray(form.fields) ? form.fields : [];
  if (fields.length === 0) issues.push({ code: 'noFields' });
  if (fields.length > FORM_LIMITS.maxFields) issues.push({ code: 'tooManyFields', max: FORM_LIMITS.maxFields });
  if (fields.filter((f) => f.type === 'optin').length > FORM_LIMITS.maxOptins) {
    issues.push({ code: 'tooManyOptins', max: FORM_LIMITS.maxOptins });
  }

  const ids = new Set<string>();
  fields.forEach((f, i) => {
    const n = i + 1;
    const label = f.label?.trim() ?? '';
    if (!label) issues.push({ code: 'labelRequired', field: n });
    const max = labelLimit(f.type);
    if (label.length > max) issues.push({ code: 'labelTooLong', field: n, max });
    if ((f.helper ?? '').length > FORM_LIMITS.helperMax) {
      issues.push({ code: 'helperTooLong', field: n, max: FORM_LIMITS.helperMax });
    }
    if (!FIELD_ID.test(f.id ?? '')) issues.push({ code: 'badFieldId', field: n });
    else if (ids.has(f.id)) issues.push({ code: 'duplicateFieldId', field: n });
    ids.add(f.id);

    if (hasOptions(f.type)) {
      const options = f.options ?? [];
      if (options.length === 0) issues.push({ code: 'needsOptions', field: n });
      if (options.length > FORM_LIMITS.maxOptions) {
        issues.push({ code: 'tooManyOptions', field: n, max: FORM_LIMITS.maxOptions });
      }
      const seen = new Set<string>();
      for (const o of options) {
        const v = o.trim();
        if (!v) issues.push({ code: 'optionEmpty', field: n });
        else if (v.length > FORM_LIMITS.optionMax) {
          issues.push({ code: 'optionTooLong', field: n, max: FORM_LIMITS.optionMax });
        } else if (seen.has(v.toLowerCase())) issues.push({ code: 'duplicateOption', field: n });
        seen.add(v.toLowerCase());
      }
    }

    if (f.saveTo) {
      const ok =
        (f.saveTo === 'name' && ['text'].includes(f.type)) ||
        (f.saveTo === 'email' && f.type === 'email') ||
        /^custom:[0-9a-f-]{36}$/i.test(f.saveTo);
      if (!ok) issues.push({ code: 'badSaveTo', field: n });
    }
  });
  return issues;
}

/** Option id sent to Meta; the reply carries the id, mapped back by index. */
function optionId(index: number): string {
  return `o${index + 1}`;
}

function component(f: FormField): Record<string, unknown> {
  const base: Record<string, unknown> = {
    name: f.id,
    label: f.label.trim(),
    required: f.required,
  };
  const helper = f.helper?.trim();
  const options = (f.options ?? []).map((title, i) => ({ id: optionId(i), title: title.trim() }));
  switch (f.type) {
    case 'text':
    case 'email':
    case 'phone':
    case 'number':
      return {
        type: 'TextInput',
        ...base,
        'input-type': f.type,
        ...(helper ? { 'helper-text': helper } : {}),
      };
    case 'paragraph':
      return { type: 'TextArea', ...base, ...(helper ? { 'helper-text': helper } : {}) };
    case 'dropdown':
      return { type: 'Dropdown', ...base, 'data-source': options };
    case 'radio':
      return { type: 'RadioButtonsGroup', ...base, 'data-source': options };
    case 'checkbox':
      return { type: 'CheckboxGroup', ...base, 'data-source': options };
    case 'date':
      return { type: 'DatePicker', ...base, ...(helper ? { 'helper-text': helper } : {}) };
    case 'optin':
      return { type: 'OptIn', ...base };
  }
}

/** The Flow JSON Meta receives for a form (one terminal screen). */
export function buildFlowJson(form: FormDefinition): Record<string, unknown> {
  const children: Record<string, unknown>[] = [];
  const intro = form.intro?.trim();
  if (intro) children.push({ type: 'TextBody', text: intro });
  for (const f of form.fields) children.push(component(f));
  const payload: Record<string, string> = {};
  for (const f of form.fields) payload[f.id] = `\${form.${f.id}}`;
  children.push({
    type: 'Footer',
    label: form.submit_label.trim(),
    'on-click-action': { name: 'complete', payload },
  });
  return {
    version: FLOW_JSON_VERSION,
    screens: [
      {
        id: FORM_SCREEN_ID,
        title: (form.title?.trim() || form.name.trim()).slice(0, FORM_LIMITS.titleMax),
        terminal: true,
        success: true,
        layout: { type: 'SingleColumnLayout', children },
      },
    ],
  };
}

// ── Tokens ──────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `wf:<formId>:<random>`; the random part makes each send distinct. */
export function makeFlowToken(formId: string, random: string = cryptoRandom()): string {
  return `wf:${formId}:${random}`;
}

export function formIdFromToken(token: unknown): string | null {
  if (typeof token !== 'string') return null;
  const m = /^wf:([^:]+):[A-Za-z0-9_-]{1,64}$/.exec(token);
  return m && UUID.test(m[1]) ? m[1].toLowerCase() : null;
}

function cryptoRandom(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// ── Replies ─────────────────────────────────────────────────

export type FormAnswer = string | string[] | boolean;

export interface ParsedFormReply {
  token: string | null;
  formId: string | null;
  raw: Record<string, unknown>;
}

/** Read `nfm_reply.response_json` (a JSON string). */
export function parseNfmReply(responseJson: unknown): ParsedFormReply | null {
  let raw: unknown = responseJson;
  if (typeof responseJson === 'string') {
    try {
      raw = JSON.parse(responseJson);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const token = typeof obj.flow_token === 'string' ? obj.flow_token : null;
  return { token, formId: formIdFromToken(token), raw: obj };
}

function optionTitle(f: FormField, id: unknown): string {
  const idx = typeof id === 'string' && /^o\d+$/.test(id) ? Number(id.slice(1)) - 1 : -1;
  return f.options?.[idx]?.trim() ?? String(id ?? '');
}

/** Answers keyed by question id, choices turned back into their text. */
export function readAnswers(fields: FormField[], raw: Record<string, unknown>): Record<string, FormAnswer> {
  const out: Record<string, FormAnswer> = {};
  for (const f of fields) {
    const v = raw[f.id];
    if (v === undefined || v === null || v === '') continue;
    if (f.type === 'checkbox') {
      const list = Array.isArray(v) ? v : [v];
      out[f.id] = list.map((x) => optionTitle(f, x)).filter(Boolean);
    } else if (f.type === 'dropdown' || f.type === 'radio') {
      out[f.id] = optionTitle(f, v);
    } else if (f.type === 'optin') {
      out[f.id] = v === true || v === 'true';
    } else {
      out[f.id] = String(v).slice(0, 4000);
    }
  }
  return out;
}

export function answerText(a: FormAnswer | undefined): string {
  if (a === undefined) return '';
  if (Array.isArray(a)) return a.join(', ');
  if (typeof a === 'boolean') return a ? 'Yes' : 'No';
  return a;
}

/** The inbox bubble text for a submitted form. */
export function replySummary(formName: string, fields: FormField[], answers: Record<string, FormAnswer>): string {
  const lines = fields
    .filter((f) => answers[f.id] !== undefined)
    .map((f) => `${f.label.trim()}: ${answerText(answers[f.id])}`);
  return [`📋 ${formName}`, ...lines].join('\n').slice(0, 4000);
}

/** `{{vars.<question id>}}` values for the form_submitted trigger. */
export function formVars(
  form: { name: string; fields: FormField[] },
  answers: Record<string, FormAnswer>,
): Record<string, string> {
  const vars: Record<string, string> = { form_name: form.name };
  for (const f of form.fields) vars[f.id] = answerText(answers[f.id]);
  return vars;
}

/** Normalise untrusted JSON from the builder into fields (server side). */
export function coerceFields(input: unknown): FormField[] {
  if (!Array.isArray(input)) return [];
  return input.slice(0, FORM_LIMITS.maxFields + 1).map((raw) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const type = (FORM_FIELD_TYPES as readonly string[]).includes(String(r.type))
      ? (r.type as FormFieldType)
      : 'text';
    const field: FormField = {
      id: typeof r.id === 'string' ? r.id : '',
      type,
      label: typeof r.label === 'string' ? r.label : '',
      required: r.required === true,
    };
    if (hasOptions(type)) {
      field.options = Array.isArray(r.options)
        ? r.options.slice(0, FORM_LIMITS.maxOptions + 1).map((o) => String(o ?? ''))
        : [];
    }
    if (typeof r.helper === 'string' && r.helper.trim()) field.helper = r.helper;
    if (typeof r.saveTo === 'string' && r.saveTo) field.saveTo = r.saveTo as FormSaveTo;
    return field;
  });
}

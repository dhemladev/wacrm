/**
 * Specific, fixable template errors (Telesure).
 *
 * Meta allows one template per name and language, refuses a template
 * whose text matches an existing one in the same language, and blocks
 * reusing a deleted name for a while. Its own reply often says only
 * "Invalid parameter"; the readable part is in error_user_title /
 * error_user_msg. This module checks the account's own templates before
 * Meta is called, and rewrites Meta's reply into what to change.
 *
 * Pure: no I/O.
 */

import { languageName } from '@/lib/ai/campaign-writer';

/** Template name as the user types: lowercase, spaces → underscores. */
export function formatTemplateNameInput(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/_{2,}/g, '_')
    .slice(0, 512);
}

/** "English (en_US)". */
export function languageLabel(code: string): string {
  const name = languageName(code);
  return name === code ? code : `${name} (${code})`;
}

/** First free "<name>_vN" among the given names. */
export function suggestTemplateName(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = name.replace(/_v\d+$/, '');
  for (let n = 2; n < 100; n++) {
    const candidate = `${base}_v${n}`.slice(0, 512);
    if (!used.has(candidate)) return candidate;
  }
  return `${base}_${Date.now() % 100000}`;
}

/** Same text for Meta's purposes: case and spacing ignored. */
export function normaliseTemplateText(text: string | null | undefined): string {
  return (text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export interface ExistingTemplateLite {
  id: string;
  name: string;
  language: string;
  status: string | null;
  body_text: string | null;
  meta_template_id: string | null;
}

/**
 * Another template on Meta with the same text in the same language, or
 * null. Only templates that reached Meta count (a never-submitted draft
 * is local only), and `excludeId` skips the template being saved.
 */
export function findDuplicateContent(
  bodyText: string,
  language: string,
  templates: ExistingTemplateLite[],
  excludeId: string | null = null,
): ExistingTemplateLite | null {
  const body = normaliseTemplateText(bodyText);
  if (!body) return null;
  return (
    templates.find(
      (t) =>
        t.id !== excludeId &&
        t.language === language &&
        !!t.meta_template_id &&
        normaliseTemplateText(t.body_text) === body,
    ) ?? null
  );
}

const STATUS_LABEL: Record<string, string> = {
  APPROVED: 'approved',
  PENDING: 'waiting for Meta review',
  REJECTED: 'rejected',
  PAUSED: 'paused',
  DISABLED: 'disabled',
  DRAFT: 'draft',
};

export function statusLabel(status: string | null | undefined): string {
  return STATUS_LABEL[String(status ?? '').toUpperCase()] ?? String(status ?? 'unknown').toLowerCase();
}

export function duplicateNameMessage(args: {
  name: string;
  language: string;
  status: string | null;
  suggestion: string;
}): string {
  return (
    `A template named "${args.name}" in ${languageLabel(args.language)} already exists in this account ` +
    `(${statusLabel(args.status)}). Meta allows only one template per name and language. ` +
    `Change the name, for example to "${args.suggestion}", or edit the existing template instead.`
  );
}

export function duplicateContentMessage(args: {
  language: string;
  other: ExistingTemplateLite;
}): string {
  return (
    `This message text is the same as your template "${args.other.name}" ` +
    `(${languageLabel(args.language)}, ${statusLabel(args.other.status)}). ` +
    `Meta does not accept two templates with the same text in the same language. ` +
    `Change the wording of the message, or use "${args.other.name}" instead.`
  );
}

interface MetaErrorLike {
  message: string;
  code?: number | null;
  subcode?: number | null;
  details?: string | null;
  userTitle?: string | null;
  userMessage?: string | null;
}

function isMetaErrorLike(err: unknown): err is MetaErrorLike {
  return (
    typeof err === 'object' &&
    err !== null &&
    typeof (err as { message?: unknown }).message === 'string' &&
    ('userMessage' in err || 'subcode' in err || 'code' in err)
  );
}

/** Meta's own words, best part first, without repeats. */
function metaWords(err: MetaErrorLike): string {
  const parts = [err.userTitle, err.userMessage, err.details, err.message]
    .map((p) => (p ?? '').trim())
    .filter(Boolean);
  const unique: string[] = [];
  for (const p of parts) {
    if (!unique.some((u) => u.toLowerCase().includes(p.toLowerCase()))) unique.push(p);
  }
  // "Invalid parameter" adds nothing when Meta also gave a real reason.
  const useful = unique.length > 1 ? unique.filter((p) => !/^invalid parameter\.?$/i.test(p)) : unique;
  return useful.join(': ');
}

/**
 * Explain a failed template create/edit. `name`/`language` are what the
 * user tried to save. Unknown errors fall back to Meta's own readable
 * text rather than a bare "Invalid parameter".
 */
export function explainTemplateError(
  err: unknown,
  ctx: { name: string; language: string; suggestion?: string },
): string {
  if (!isMetaErrorLike(err)) return err instanceof Error ? err.message : String(err);
  const said = metaWords(err);
  const text = said.toLowerCase();
  const lang = languageLabel(ctx.language);
  const suggestion = ctx.suggestion ?? suggestTemplateName(ctx.name, []);
  const tail = said ? ` (Meta: ${said})` : '';

  if (err.subcode === 2388023 || /being deleted|was deleted|recently deleted/.test(text)) {
    return (
      `"${ctx.name}" in ${lang} was deleted recently, and Meta blocks reusing a deleted name in the same ` +
      `language for up to 4 weeks. Use a different name, for example "${suggestion}".${tail}`
    );
  }
  if (err.subcode === 2388024 || /already exists|already (has|have) .*content|name.*(taken|in use)/.test(text)) {
    return (
      `Your WhatsApp account already has a template named "${ctx.name}" in ${lang} ` +
      `(it may have been made in Meta's own tools). Change the name, for example to "${suggestion}", ` +
      `or click Sync from Meta to bring the existing one in.${tail}`
    );
  }
  if (/duplicate|same content|identical|same (text|body|wording)/.test(text)) {
    return (
      `Meta already has a template with the same text in ${lang}. Change the wording of the message ` +
      `so it is clearly different, or use the existing template instead.${tail}`
    );
  }
  if (/variable.*(start|end|beginning)|(start|end|begin)s? with a (variable|parameter)/.test(text)) {
    return `The message cannot start or end with a variable like {{1}}. Add some words before or after it.${tail}`;
  }
  if (/too many (variables|parameters)|(variables|parameters).*(ratio|length)/.test(text)) {
    return `The message has too many variables for its length. Add more words or use fewer {{ }} variables.${tail}`;
  }
  if (/(limit|maximum).*(templates|reached)|template limit/.test(text)) {
    return `Your WhatsApp account has reached Meta's limit on the number of templates. Delete templates you no longer use, then try again.${tail}`;
  }
  return said ? `Meta rejected the template: ${said}` : err.message;
}

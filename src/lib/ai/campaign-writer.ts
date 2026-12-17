/**
 * AI campaign writer (Telesure R2 M4). The client describes an offer;
 * their own AI provider (Settings → AI agent) writes three WhatsApp
 * template drafts. Model output is never trusted: every draft is
 * rebuilt from known fields, links and phone numbers come only from the
 * brief, and anything that fails Meta's template rules is dropped.
 */

import type { TemplateButton } from '@/types';
import {
  extractVariableIndices,
  TEMPLATE_LIMITS,
  validateTemplatePayload,
  type TemplatePayload,
} from '@/lib/whatsapp/template-validators';
import { isValidDestination } from '@/lib/links/short-links';

export const WRITER_TONES = ['friendly', 'professional', 'festive', 'urgent', 'premium'] as const;
export type WriterTone = (typeof WRITER_TONES)[number];

export const WRITER_CTAS = ['none', 'quick_reply', 'url', 'phone'] as const;
export type WriterCta = (typeof WRITER_CTAS)[number];

export interface CampaignBrief {
  offer: string;
  audience: string;
  brand: string;
  tone: WriterTone;
  language: string;
  category: 'Marketing' | 'Utility';
  cta: WriterCta;
  ctaUrl: string | null;
  ctaPhone: string | null;
}

export interface WriterDraft {
  name: string;
  category: 'Marketing' | 'Utility';
  language: string;
  body_text: string;
  body_samples: string[];
  footer_text: string;
  buttons: TemplateButton[];
}

const MAX_OFFER = 1000;
const MAX_SHORT = 120;
export const MAX_DRAFTS = 3;

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** Validate the request body. Returns an error key or the brief. */
export function parseBrief(raw: unknown): { ok: true; brief: CampaignBrief } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'offerRequired' };
  const r = raw as Record<string, unknown>;
  const offer = text(r.offer, MAX_OFFER);
  if (offer.length < 10) return { ok: false, error: 'offerRequired' };
  const tone = WRITER_TONES.includes(r.tone as WriterTone) ? (r.tone as WriterTone) : 'friendly';
  const cta = WRITER_CTAS.includes(r.cta as WriterCta) ? (r.cta as WriterCta) : 'none';
  const category = r.category === 'Utility' ? 'Utility' : 'Marketing';
  const language = /^[a-z]{2,3}(_[A-Z]{2})?$/.test(String(r.language ?? '')) ? String(r.language) : 'en_US';

  let ctaUrl: string | null = null;
  let ctaPhone: string | null = null;
  if (cta === 'url') {
    ctaUrl = text(r.ctaUrl, 2000);
    if (!isValidDestination(ctaUrl)) return { ok: false, error: 'ctaUrlInvalid' };
  }
  if (cta === 'phone') {
    ctaPhone = text(r.ctaPhone, 20).replace(/[\s-]/g, '');
    if (!/^\+\d{8,15}$/.test(ctaPhone)) return { ok: false, error: 'ctaPhoneInvalid' };
  }

  return {
    ok: true,
    brief: {
      offer,
      audience: text(r.audience, MAX_SHORT),
      brand: text(r.brand, MAX_SHORT),
      tone,
      language,
      category,
      cta,
      ctaUrl,
      ctaPhone,
    },
  };
}

const LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  hi: 'Hindi',
  mr: 'Marathi',
  gu: 'Gujarati',
  ta: 'Tamil',
  te: 'Telugu',
  kn: 'Kannada',
  ml: 'Malayalam',
  bn: 'Bengali',
  pa: 'Punjabi',
  ur: 'Urdu',
  es: 'Spanish',
  pt: 'Portuguese',
  ko: 'Korean',
  ar: 'Arabic',
  fr: 'French',
  de: 'German',
};

export function languageName(code: string): string {
  return LANGUAGE_NAMES[code.split('_')[0]] ?? code;
}

/** System prompt + one user message for the provider. */
export function buildWriterPrompt(brief: CampaignBrief): { systemPrompt: string; userMessage: string } {
  const systemPrompt = [
    'You write WhatsApp Business message templates that Meta will approve.',
    'Rules you must follow:',
    `- Body: at most ${TEMPLATE_LIMITS.bodyMaxLength} characters, ideally 250–550. Plain text; *bold* and emojis are fine (at most 4 emojis).`,
    '- Personalise with numbered variables {{1}}, {{2}}… (at most 3). {{1}} is the customer\'s first name. Variables must be numbered in order, never adjacent to each other, and never at the very start or end of the body.',
    '- Give one realistic sample value for every variable.',
    '- No misleading claims, no fake urgency like "last chance" unless the offer says so, no requests for passwords, card numbers or OTPs, no links or phone numbers in the body.',
    `- Footer: optional, at most ${TEMPLATE_LIMITS.footerMaxLength} characters (e.g. how to opt out).`,
    `- Button labels: at most ${TEMPLATE_LIMITS.buttonTextMaxLength} characters.`,
    '- Template name: lowercase letters, digits and underscores only, at most 40 characters.',
    'Answer with JSON only, no prose and no code fences, in exactly this shape:',
    '{"drafts":[{"name":"...","body":"...","samples":["..."],"footer":"...","buttons":["..."]}]}',
    `Write exactly ${MAX_DRAFTS} clearly different drafts (different angle or structure, not just synonyms).`,
  ].join('\n');

  const cta =
    brief.cta === 'quick_reply'
      ? 'Two quick-reply buttons the customer can tap (for example "Yes, I want it" / "Not now"). Put both labels in "buttons".'
      : brief.cta === 'url'
        ? 'One link button that opens the offer page. Put only its label in "buttons" (e.g. "Shop now"); the link itself is added later.'
        : brief.cta === 'phone'
          ? 'One call button. Put only its label in "buttons" (e.g. "Call us"); the number is added later.'
          : 'No buttons: "buttons" must be an empty array.';

  const userMessage = [
    `Offer / message: ${brief.offer}`,
    brief.brand ? `Business name: ${brief.brand}` : null,
    brief.audience ? `Audience: ${brief.audience}` : null,
    `Tone: ${brief.tone}`,
    `Language: write the body, footer and button labels in ${languageName(brief.language)}.`,
    `Template category: ${brief.category}${brief.category === 'Utility' ? ' (transactional update, no promotion)' : ''}.`,
    `Buttons: ${cta}`,
  ]
    .filter(Boolean)
    .join('\n');

  return { systemPrompt, userMessage };
}

/** Pull the JSON object out of a reply that may wrap it in prose or fences. */
function extractJson(raw: string): unknown {
  const cleaned = raw.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

export function normaliseTemplateName(raw: unknown, fallback: string): string {
  const name = String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
  return name || fallback;
}

function buttonsFor(brief: CampaignBrief, labels: unknown): TemplateButton[] | null {
  const list = Array.isArray(labels)
    ? labels.map((l) => text(l, TEMPLATE_LIMITS.buttonTextMaxLength)).filter(Boolean)
    : [];
  switch (brief.cta) {
    case 'none':
      return [];
    case 'quick_reply': {
      const replies = list.slice(0, 3);
      return replies.length > 0 ? replies.map((t) => ({ type: 'QUICK_REPLY' as const, text: t })) : null;
    }
    case 'url':
      return [{ type: 'URL', text: list[0] || 'Learn more', url: brief.ctaUrl ?? '' }];
    case 'phone':
      return [{ type: 'PHONE_NUMBER', text: list[0] || 'Call us', phone_number: brief.ctaPhone ?? '' }];
  }
}

/**
 * Turn the model's reply into valid drafts. Each candidate is rebuilt
 * from scratch and checked with the same validator the submit route
 * uses; invalid ones are dropped rather than shown.
 */
export function parseDrafts(raw: string, brief: CampaignBrief): WriterDraft[] {
  const json = extractJson(raw);
  const list =
    json && typeof json === 'object' && Array.isArray((json as { drafts?: unknown }).drafts)
      ? ((json as { drafts: unknown[] }).drafts)
      : Array.isArray(json)
        ? (json as unknown[])
        : [];

  const drafts: WriterDraft[] = [];
  const names = new Set<string>();
  for (const [i, item] of list.entries()) {
    if (drafts.length >= MAX_DRAFTS) break;
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    // Reject rather than cut: a truncated body would end mid-sentence.
    const body = typeof d.body === 'string' ? d.body.trim() : '';
    if (!body || body.length > TEMPLATE_LIMITS.bodyMaxLength) continue;
    // Meta rejects a body that starts or ends with a variable.
    if (/^\{\{\s*\d+\s*\}\}/.test(body) || /\{\{\s*\d+\s*\}\}$/.test(body)) continue;
    const varCount = extractVariableIndices(body).length;
    const samples = (Array.isArray(d.samples) ? d.samples : [])
      .map((s) => text(s, 60))
      .slice(0, varCount);
    if (samples.length < varCount || samples.some((s) => !s)) continue;
    const buttons = buttonsFor(brief, d.buttons);
    if (!buttons) continue;

    let name = normaliseTemplateName(d.name, `campaign_${i + 1}`);
    while (names.has(name)) name = `${name.slice(0, 37)}_${i + 1}`;

    const draft: WriterDraft = {
      name,
      category: brief.category,
      language: brief.language,
      body_text: body,
      body_samples: samples,
      footer_text: text(d.footer, TEMPLATE_LIMITS.footerMaxLength),
      buttons,
    };

    const payload: TemplatePayload = {
      name: draft.name,
      category: draft.category,
      language: draft.language,
      body_text: draft.body_text,
      footer_text: draft.footer_text || undefined,
      buttons: draft.buttons.length > 0 ? draft.buttons : undefined,
      sample_values: samples.length > 0 ? { body: samples } : undefined,
    };
    try {
      validateTemplatePayload(payload);
    } catch {
      continue;
    }
    names.add(name);
    drafts.push(draft);
  }
  return drafts;
}

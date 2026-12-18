import { describe, expect, it } from 'vitest';
import { MetaApiError } from './meta-api';
import {
  duplicateContentMessage,
  duplicateNameMessage,
  explainTemplateError,
  findDuplicateContent,
  formatTemplateNameInput,
  languageLabel,
  suggestTemplateName,
  type ExistingTemplateLite,
} from './template-errors';

describe('formatTemplateNameInput', () => {
  it('lowercases and turns spaces into underscores as you type', () => {
    expect(formatTemplateNameInput('Diwali Offer')).toBe('diwali_offer');
    expect(formatTemplateNameInput('DIWALI ')).toBe('diwali_');
    expect(formatTemplateNameInput('New  Year - Sale!')).toBe('new_year_sale');
    expect(formatTemplateNameInput('order_2026')).toBe('order_2026');
  });
});

describe('suggestTemplateName', () => {
  it('finds the next free _vN', () => {
    expect(suggestTemplateName('offer', ['offer'])).toBe('offer_v2');
    expect(suggestTemplateName('offer', ['offer', 'offer_v2', 'offer_v3'])).toBe('offer_v4');
    expect(suggestTemplateName('offer_v2', ['offer_v2'])).toBe('offer_v3');
  });
});

const tpl = (over: Partial<ExistingTemplateLite>): ExistingTemplateLite => ({
  id: 'a',
  name: 'diwali_offer',
  language: 'en_US',
  status: 'APPROVED',
  body_text: 'Hi {{1}}, 30% off  this Diwali!',
  meta_template_id: '123',
  ...over,
});

describe('findDuplicateContent', () => {
  it('matches the same text in the same language, ignoring case and spacing', () => {
    expect(findDuplicateContent('hi {{1}}, 30% OFF this Diwali!', 'en_US', [tpl({})])?.name).toBe('diwali_offer');
  });

  it('ignores other languages, never-submitted drafts and the template itself', () => {
    const body = 'Hi {{1}}, 30% off this Diwali!';
    expect(findDuplicateContent(body, 'hi', [tpl({})])).toBeNull();
    expect(findDuplicateContent(body, 'en_US', [tpl({ meta_template_id: null })])).toBeNull();
    expect(findDuplicateContent(body, 'en_US', [tpl({})], 'a')).toBeNull();
    expect(findDuplicateContent('Something else', 'en_US', [tpl({})])).toBeNull();
  });
});

describe('messages', () => {
  it('names the template, language, status and a fix', () => {
    expect(languageLabel('en_US')).toBe('English (en_US)');
    expect(
      duplicateNameMessage({ name: 'diwali_offer', language: 'en_US', status: 'PENDING', suggestion: 'diwali_offer_v2' }),
    ).toBe(
      'A template named "diwali_offer" in English (en_US) already exists in this account (waiting for Meta review). ' +
        'Meta allows only one template per name and language. Change the name, for example to "diwali_offer_v2", ' +
        'or edit the existing template instead.',
    );
    expect(duplicateContentMessage({ language: 'en_US', other: tpl({}) })).toContain(
      'same as your template "diwali_offer" (English (en_US), approved)',
    );
  });
});

function metaError(fields: { message?: string; subcode?: number; userTitle?: string; userMessage?: string }) {
  return new MetaApiError(fields.message ?? 'Invalid parameter', {
    code: 100,
    subcode: fields.subcode ?? null,
    httpStatus: 400,
    userTitle: fields.userTitle ?? null,
    userMessage: fields.userMessage ?? null,
  });
}

describe('explainTemplateError', () => {
  const ctx = { name: 'diwali_offer', language: 'en_US', suggestion: 'diwali_offer_v2' };

  it('explains a name that already exists on Meta', () => {
    const msg = explainTemplateError(
      metaError({
        subcode: 2388024,
        userTitle: 'Message template already exists',
        userMessage: 'There is already English (US) content for this template.',
      }),
      ctx,
    );
    expect(msg).toContain('already has a template named "diwali_offer" in English (en_US)');
    expect(msg).toContain('"diwali_offer_v2"');
    expect(msg).toContain('Sync from Meta');
    expect(msg).toContain('Meta: Message template already exists');
    expect(msg).not.toContain('Invalid parameter');
  });

  it('explains a recently deleted name', () => {
    expect(
      explainTemplateError(metaError({ userMessage: 'Content in this language is being deleted.' }), ctx),
    ).toContain('deleted recently');
  });

  it('explains duplicate content', () => {
    expect(
      explainTemplateError(metaError({ userTitle: 'Duplicate content', userMessage: 'This template has the same content as an existing one.' }), ctx),
    ).toContain('same text in English (en_US)');
  });

  it("falls back to Meta's readable text instead of a bare Invalid parameter", () => {
    expect(
      explainTemplateError(metaError({ userTitle: 'Header format incorrect', userMessage: 'The header image is too large.' }), ctx),
    ).toBe('Meta rejected the template: Header format incorrect: The header image is too large.');
    expect(explainTemplateError(new Error('network down'), ctx)).toBe('network down');
  });
});

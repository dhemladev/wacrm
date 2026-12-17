import { describe, expect, it } from 'vitest';
import {
  buildWriterPrompt,
  languageName,
  normaliseTemplateName,
  parseBrief,
  parseDrafts,
  type CampaignBrief,
} from './campaign-writer';

const brief = (over: Partial<CampaignBrief> = {}): CampaignBrief => ({
  offer: 'Diwali sale: 30% off silk sarees until 5 Nov',
  audience: 'past buyers',
  brand: 'Asha Silks',
  tone: 'festive',
  language: 'en_US',
  category: 'Marketing',
  cta: 'url',
  ctaUrl: 'https://ashasilks.in/diwali',
  ctaPhone: null,
  ...over,
});

describe('parseBrief', () => {
  it('needs a real offer', () => {
    expect(parseBrief(null)).toEqual({ ok: false, error: 'offerRequired' });
    expect(parseBrief({ offer: 'sale' })).toEqual({ ok: false, error: 'offerRequired' });
  });

  it('defaults unknown tone, cta, category and language', () => {
    const r = parseBrief({ offer: 'Big sale on all sarees', tone: 'angry', cta: 'sms', category: 'Authentication', language: 'english' });
    expect(r).toMatchObject({ ok: true, brief: { tone: 'friendly', cta: 'none', category: 'Marketing', language: 'en_US' } });
  });

  it('checks the link and phone number', () => {
    expect(parseBrief({ offer: 'Big sale on all sarees', cta: 'url', ctaUrl: 'javascript:alert(1)' })).toEqual({ ok: false, error: 'ctaUrlInvalid' });
    expect(parseBrief({ offer: 'Big sale on all sarees', cta: 'phone', ctaPhone: '98765' })).toEqual({ ok: false, error: 'ctaPhoneInvalid' });
    expect(parseBrief({ offer: 'Big sale on all sarees', cta: 'phone', ctaPhone: '+91 98765-43210' })).toMatchObject({
      ok: true,
      brief: { ctaPhone: '+919876543210' },
    });
  });
});

describe('buildWriterPrompt', () => {
  it('includes the brief, language and Meta rules', () => {
    const { systemPrompt, userMessage } = buildWriterPrompt(brief({ language: 'hi' }));
    expect(systemPrompt).toContain('1024');
    expect(systemPrompt).toContain('JSON only');
    expect(userMessage).toContain('Asha Silks');
    expect(userMessage).toContain('Hindi');
    expect(userMessage).toContain('link button');
    expect(userMessage).not.toContain('ashasilks.in');
    expect(languageName('xx_YY')).toBe('xx_YY');
  });
});

describe('normaliseTemplateName', () => {
  it('makes a Meta-safe name', () => {
    expect(normaliseTemplateName('Diwali Sale 2026!', 'x')).toBe('diwali_sale_2026');
    expect(normaliseTemplateName('', 'campaign_1')).toBe('campaign_1');
  });
});

describe('parseDrafts', () => {
  const good = {
    name: 'Diwali Silk Sale',
    body: 'Hi {{1}}, our Diwali sale is here: 30% off every silk saree till 5 Nov. 🪔',
    samples: ['Asha'],
    footer: 'Reply STOP to opt out',
    buttons: ['Shop now'],
  };

  it('reads fenced JSON and rebuilds buttons from the brief', () => {
    const raw = 'Here you go:\n```json\n' + JSON.stringify({ drafts: [good] }) + '\n```';
    const [draft] = parseDrafts(raw, brief());
    expect(draft).toEqual({
      name: 'diwali_silk_sale',
      category: 'Marketing',
      language: 'en_US',
      body_text: good.body,
      body_samples: ['Asha'],
      footer_text: 'Reply STOP to opt out',
      buttons: [{ type: 'URL', text: 'Shop now', url: 'https://ashasilks.in/diwali' }],
    });
  });

  it('drops drafts that break template rules and keeps at most three', () => {
    const drafts = [
      { ...good, body: '{{1}} starts with a variable' },
      { ...good, samples: [] },
      { ...good, body: 'x'.repeat(1100) },
      good,
      { ...good, name: 'Diwali Silk Sale' },
      { ...good, name: 'third' },
      { ...good, name: 'fourth' },
    ];
    const out = parseDrafts(JSON.stringify({ drafts }), brief());
    expect(out.map((d) => d.name)).toEqual(['diwali_silk_sale', 'diwali_silk_sale_5', 'third']);
  });

  it('ignores model-supplied links and phone numbers', () => {
    const out = parseDrafts(
      JSON.stringify({ drafts: [{ ...good, buttons: [{ type: 'URL', url: 'https://evil.test' }] }] }),
      brief({ cta: 'phone', ctaUrl: null, ctaPhone: '+919876543210' }),
    );
    expect(out[0].buttons).toEqual([{ type: 'PHONE_NUMBER', text: 'Call us', phone_number: '+919876543210' }]);
  });

  it('builds quick replies and no-button drafts', () => {
    const qr = parseDrafts(JSON.stringify({ drafts: [{ ...good, buttons: ['Yes', 'Not now'] }] }), brief({ cta: 'quick_reply' }));
    expect(qr[0].buttons).toEqual([
      { type: 'QUICK_REPLY', text: 'Yes' },
      { type: 'QUICK_REPLY', text: 'Not now' },
    ]);
    const none = parseDrafts(JSON.stringify({ drafts: [good] }), brief({ cta: 'none' }));
    expect(none[0].buttons).toEqual([]);
  });

  it('returns nothing for unusable output', () => {
    expect(parseDrafts('Sorry, I cannot help with that.', brief())).toEqual([]);
    expect(parseDrafts('{"drafts": [', brief())).toEqual([]);
  });
});

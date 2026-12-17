import { describe, expect, it } from 'vitest';
import type { CarouselCard, MessageTemplate } from '@/types';
import { validateTemplatePayload, type TemplatePayload } from './template-validators';
import { buildMetaTemplatePayload } from './template-components';
import { buildSendComponents } from './template-send-builder';
import { templateMessageView } from './template-message-view';

function card(n: number, over: Partial<CarouselCard> = {}): CarouselCard {
  return {
    header_type: 'image',
    media_url: `https://cdn.test/${n}.jpg`,
    body_text: `Saree ${n} at {{1}} off`,
    body_examples: ['20%'],
    buttons: [
      { type: 'QUICK_REPLY', text: 'More like this' },
      { type: 'URL', text: 'Buy', url: 'https://shop.in/p/{{1}}', example: `sku${n}` },
    ],
    ...over,
  };
}

const base: TemplatePayload = {
  name: 'saree_carousel',
  category: 'Marketing',
  language: 'en',
  body_text: 'Hi {{1}}, our Diwali picks:',
  sample_values: { body: ['Asha'] },
  carousel_cards: [card(1), card(2)],
};

function expectInvalid(payload: TemplatePayload, message: RegExp) {
  expect(() => validateTemplatePayload(payload)).toThrow(message);
}

describe('carousel validation', () => {
  it('accepts a valid two-card carousel', () => {
    expect(() => validateTemplatePayload(base)).not.toThrow();
  });

  it('enforces Meta rules', () => {
    expectInvalid({ ...base, category: 'Utility' }, /Marketing/);
    expectInvalid({ ...base, footer_text: 'Reply STOP' }, /header, footer and buttons/);
    expectInvalid({ ...base, carousel_cards: [card(1)] }, /2–10 cards/);
    expectInvalid({ ...base, carousel_cards: Array.from({ length: 11 }, (_, i) => card(i)) }, /2–10 cards/);
    expectInvalid({ ...base, carousel_cards: [card(1), card(2, { header_type: 'video' })] }, /same media/);
    expectInvalid({ ...base, carousel_cards: [card(1), card(2, { media_url: '' })] }, /Card 2: add an image/);
    expectInvalid({ ...base, carousel_cards: [card(1), card(2, { body_text: undefined })] }, /every card text, or none/);
    expectInvalid({ ...base, carousel_cards: [card(1), card(2, { body_text: 'x'.repeat(161) })] }, /160/);
    expectInvalid({ ...base, carousel_cards: [card(1), card(2, { body_examples: [''] })] }, /sample value/);
    expectInvalid(
      { ...base, carousel_cards: [card(1), card(2, { buttons: [{ type: 'QUICK_REPLY', text: 'Hi' }] })] },
      /same buttons in the same order/,
    );
    expectInvalid({ ...base, carousel_cards: [card(1, { buttons: [] }), card(2, { buttons: [] })] }, /1 or 2 buttons/);
    expectInvalid(
      {
        ...base,
        carousel_cards: [
          card(1, { buttons: [{ type: 'URL', text: 'Buy', url: 'https://t.in/{{1}}', example: 'x', destination: 'https://a.in' }] }),
          card(2, { buttons: [{ type: 'URL', text: 'Buy', url: 'https://t.in/{{1}}', example: 'x' }] }),
        ],
      },
      /click tracking/,
    );
  });

  it('allows cards without text when none have it', () => {
    const noText = (n: number) => card(n, { body_text: undefined, body_examples: undefined });
    expect(() => validateTemplatePayload({ ...base, carousel_cards: [noText(1), noText(2)] })).not.toThrow();
  });
});

describe('carousel Meta payload', () => {
  it('sends a body and one CAROUSEL component with handle, text and buttons per card', () => {
    const payload = buildMetaTemplatePayload({
      ...base,
      carousel_cards: [card(1, { header_handle: 'h1' }), card(2, { header_handle: 'h2' })],
    });
    expect(payload.category).toBe('MARKETING');
    expect(payload.components.map((c) => c.type)).toEqual(['BODY', 'CAROUSEL']);
    const first = payload.components[1].cards?.[0].components;
    expect(first).toEqual([
      { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['h1'] } },
      { type: 'BODY', text: 'Saree 1 at {{1}} off', example: { body_text: [['20%']] } },
      {
        type: 'BUTTONS',
        buttons: [
          { type: 'QUICK_REPLY', text: 'More like this' },
          { type: 'URL', text: 'Buy', url: 'https://shop.in/p/{{1}}', example: ['sku1'] },
        ],
      },
    ]);
  });
});

const template = {
  id: 't',
  user_id: 'u',
  name: 'saree_carousel',
  category: 'Marketing',
  body_text: 'Hi {{1}}, our Diwali picks:',
  carousel_cards: [card(1), card(2)],
} as unknown as MessageTemplate;

describe('carousel send components', () => {
  it('sends every card with media, text values, quick-reply payloads and URL values', () => {
    const out = buildSendComponents(template, {
      body: ['Asha'],
      cards: [{ mediaUrl: 'https://signed.test/1.jpg' }, { body: ['30%'], buttonParams: { 1: 'sku99' } }],
    });
    expect(out[0]).toEqual({ type: 'body', parameters: [{ type: 'text', text: 'Asha' }] });
    expect(out[1]).toEqual({
      type: 'carousel',
      cards: [
        {
          card_index: 0,
          components: [
            { type: 'header', parameters: [{ type: 'image', image: { link: 'https://signed.test/1.jpg' } }] },
            { type: 'body', parameters: [{ type: 'text', text: '20%' }] },
            { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'More like this' }] },
            { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'sku1' }] },
          ],
        },
        {
          card_index: 1,
          components: [
            { type: 'header', parameters: [{ type: 'image', image: { link: 'https://cdn.test/2.jpg' } }] },
            { type: 'body', parameters: [{ type: 'text', text: '30%' }] },
            { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: 'More like this' }] },
            { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'sku99' }] },
          ],
        },
      ],
    });
  });

  it('skips static URL and phone buttons and uses video media', () => {
    const t2 = {
      ...template,
      body_text: 'New arrivals',
      carousel_cards: [1, 2].map((n) =>
        card(n, {
          header_type: 'video',
          media_url: `https://cdn.test/${n}.mp4`,
          body_text: undefined,
          body_examples: undefined,
          buttons: [
            { type: 'URL', text: 'Shop', url: 'https://shop.in' },
            { type: 'PHONE_NUMBER', text: 'Call', phone_number: '+919876543210' },
          ],
        }),
      ),
    } as MessageTemplate;
    const out = buildSendComponents(t2, {});
    expect(out).toHaveLength(1);
    const first = out[0].type === 'carousel' ? out[0].cards[0].components : [];
    expect(first).toEqual([
      { type: 'header', parameters: [{ type: 'video', video: { link: 'https://cdn.test/1.mp4' } }] },
    ]);
  });
});

describe('carousel in the inbox view', () => {
  it('lists the cards', () => {
    const view = templateMessageView({ media_url: null } as never, template);
    expect(view.cards).toHaveLength(2);
    expect(view.cards[0]).toMatchObject({
      header: { type: 'image', url: 'https://cdn.test/1.jpg' },
      body: 'Saree 1 at {{1}} off',
    });
  });
});

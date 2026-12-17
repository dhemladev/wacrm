import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TemplateButton } from '@/types';
import {
  generateLinkCode,
  isLinkPreviewBot,
  isValidDestination,
  LINK_CODE_RE,
  mergeLinkDestinations,
  shortLinkAction,
  shortLinkBase,
  splitLinkDestinations,
  trackedButtons,
  trackedButtonUrl,
} from './short-links';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('shortLinkBase', () => {
  it('prefers the short domain, else the site /r path', () => {
    vi.stubEnv('NEXT_PUBLIC_SHORT_LINK_BASE_URL', 'https://tlsr.in/');
    expect(shortLinkBase()).toBe('https://tlsr.in');
    vi.stubEnv('NEXT_PUBLIC_SHORT_LINK_BASE_URL', '');
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://wacrm.telesure.in/');
    expect(shortLinkBase()).toBe('https://wacrm.telesure.in/r');
    expect(trackedButtonUrl()).toBe('https://wacrm.telesure.in/r/{{1}}');
  });
});

describe('generateLinkCode', () => {
  it('makes 7 base62 characters', () => {
    for (let i = 0; i < 200; i++) expect(generateLinkCode()).toMatch(LINK_CODE_RE);
  });
  it('skips biased bytes instead of wrapping them', () => {
    // 248..255 must be rejected; 0 → "A", 61 → "9".
    const bytes = [255, 250, 248, 0, 61, 1, 2, 3, 4, 5];
    const code = generateLinkCode(() => Uint8Array.from(bytes));
    expect(code).toBe('A9BCDEF');
  });
});

describe('isValidDestination', () => {
  it('accepts http(s) pages only', () => {
    expect(isValidDestination('https://shop.in/offer?x=1')).toBe(true);
    expect(isValidDestination('http://shop.in')).toBe(true);
    expect(isValidDestination('javascript:alert(1)')).toBe(false);
    expect(isValidDestination('data:text/html,hi')).toBe(false);
    expect(isValidDestination('shop.in/offer')).toBe(false);
    expect(isValidDestination('')).toBe(false);
  });
});

describe('tracked buttons', () => {
  const buttons: TemplateButton[] = [
    { type: 'QUICK_REPLY', text: 'Stop' },
    { type: 'URL', text: 'Shop', url: 'https://tlsr.in/{{1}}', example: 'Ab3x9Kq' },
    { type: 'URL', text: 'Static', url: 'https://shop.in/about' },
  ];

  it('lists only dynamic URL buttons with a valid destination', () => {
    expect(
      trackedButtons({
        buttons,
        link_destinations: {
          '1': 'https://shop.in/sale',
          '2': 'https://shop.in/x', // static URL: can't carry a code
          '0': 'https://shop.in/y', // not a URL button
          '5': 'https://shop.in/z', // no such button
        },
      }),
    ).toEqual([{ index: 1, destination: 'https://shop.in/sale' }]);
    expect(trackedButtons({ buttons, link_destinations: { '1': 'javascript:x' } })).toEqual([]);
    expect(trackedButtons({ buttons, link_destinations: null })).toEqual([]);
  });

  it('splits destinations out of the buttons and merges them back', () => {
    const withDest: TemplateButton[] = [
      buttons[0],
      { ...(buttons[1] as Extract<TemplateButton, { type: 'URL' }>), destination: ' https://shop.in/sale ' },
      buttons[2],
    ];
    const split = splitLinkDestinations(withDest);
    expect(split.link_destinations).toEqual({ '1': 'https://shop.in/sale' });
    expect(split.buttons?.[1]).not.toHaveProperty('destination');
    expect(mergeLinkDestinations(split.buttons, split.link_destinations)[1]).toMatchObject({
      destination: 'https://shop.in/sale',
    });
    expect(splitLinkDestinations(buttons).link_destinations).toBeNull();
    expect(splitLinkDestinations([])).toEqual({ buttons: null, link_destinations: null });
  });
});

describe('isLinkPreviewBot', () => {
  it('flags preview fetchers and missing agents, not phones', () => {
    expect(isLinkPreviewBot('WhatsApp/2.24.1 A')).toBe(true);
    expect(isLinkPreviewBot('facebookexternalhit/1.1')).toBe(true);
    expect(isLinkPreviewBot(null)).toBe(true);
    expect(
      isLinkPreviewBot(
        'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
      ),
    ).toBe(false);
    expect(
      isLinkPreviewBot(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      ),
    ).toBe(false);
  });
});

describe('shortLinkAction', () => {
  it('serves only codes on the short host', () => {
    expect(shortLinkAction('tlsr.in', '/Ab3x9Kq', 'tlsr.in')).toEqual({ kind: 'rewrite', path: '/r/Ab3x9Kq' });
    expect(shortLinkAction('TLSR.in:443', '/Ab3x9Kq/', 'tlsr.in')).toEqual({ kind: 'rewrite', path: '/r/Ab3x9Kq' });
    expect(shortLinkAction('tlsr.in', '/', 'tlsr.in')).toEqual({ kind: 'home' });
    expect(shortLinkAction('tlsr.in', '/dashboard', 'tlsr.in')).toEqual({ kind: 'not_found' });
    expect(shortLinkAction('tlsr.in', '/api/whatsapp/send', 'tlsr.in')).toEqual({ kind: 'not_found' });
  });
  it('lets /r/<code> through on the app host and ignores everything else', () => {
    expect(shortLinkAction('wacrm.telesure.in', '/r/Ab3x9Kq', 'tlsr.in')).toEqual({ kind: 'pass' });
    expect(shortLinkAction('wacrm.telesure.in', '/dashboard', 'tlsr.in')).toBeNull();
    expect(shortLinkAction('wacrm.telesure.in', '/Ab3x9Kq', undefined)).toBeNull();
  });
});

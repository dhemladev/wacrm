import { describe, expect, it } from 'vitest';

import {
  filterContactsInMemory,
  isSaveableAudience,
  normaliseSegmentName,
  parseSegmentAudience,
} from './segments';

describe('filterContactsInMemory', () => {
  const people = [
    { id: 'a', name: 'Asha Rao', phone: '+91 98765 43210', phone_normalized: '919876543210', email: null, created_at: '2026-12-01' },
    { id: 'b', name: 'Ben', phone: '+1 415 555 0100', phone_normalized: '14155550100', email: 'ben@shop.com', created_at: '2026-12-10' },
    { id: 'c', name: null, phone: '+91 99999 00000', phone_normalized: '919999900000', email: null, created_at: '2026-12-05' },
  ];
  it('sorts newest first with no filters', () => {
    expect(filterContactsInMemory(people, '', null).map((c) => c.id)).toEqual(['b', 'c', 'a']);
  });
  it('matches name, email or phone digits', () => {
    expect(filterContactsInMemory(people, 'asha', null).map((c) => c.id)).toEqual(['a']);
    expect(filterContactsInMemory(people, 'SHOP.COM', null).map((c) => c.id)).toEqual(['b']);
    expect(filterContactsInMemory(people, '99999', null).map((c) => c.id)).toEqual(['c']);
  });
  it('applies the country pattern', () => {
    expect(filterContactsInMemory(people, '', '91%').map((c) => c.id)).toEqual(['c', 'a']);
  });
});

describe('isSaveableAudience', () => {
  it('accepts complete filters and refuses CSV or half-built ones', () => {
    expect(isSaveableAudience({ type: 'all' })).toBe(true);
    expect(isSaveableAudience({ type: 'tags', tagIds: ['t'] })).toBe(true);
    expect(isSaveableAudience({ type: 'tags', tagIds: [] })).toBe(false);
    expect(
      isSaveableAudience({ type: 'custom_field', customField: { fieldId: 'f', operator: 'is', value: '' } }),
    ).toBe(false);
    expect(isSaveableAudience({ type: 'broadcast', broadcastId: 'b', retargetStatus: 'not_read' })).toBe(true);
    expect(isSaveableAudience({ type: 'broadcast', broadcastId: 'b' })).toBe(false);
    expect(isSaveableAudience({ type: 'csv', csvContacts: [{ phone: '+911' }] })).toBe(false);
  });
});

describe('parseSegmentAudience', () => {
  it('reads a stored retargeting segment', () => {
    expect(
      parseSegmentAudience({
        type: 'broadcast',
        broadcastId: 'b',
        retargetStatus: 'read_not_replied',
        excludeTagIds: ['x', 5],
        countryCode: '91',
      }),
    ).toEqual({
      type: 'broadcast',
      broadcastId: 'b',
      retargetStatus: 'read_not_replied',
      excludeTagIds: ['x'],
      countryCode: '91',
    });
  });

  it('keeps a valid custom-field rule', () => {
    expect(
      parseSegmentAudience({ type: 'custom_field', customField: { fieldId: 'f', operator: 'contains', value: 'vip' } }),
    ).toEqual({ type: 'custom_field', customField: { fieldId: 'f', operator: 'contains', value: 'vip' } });
  });

  it('returns null for anything that could widen to everyone by mistake', () => {
    expect(parseSegmentAudience(null)).toBeNull();
    expect(parseSegmentAudience({ type: 'csv' })).toBeNull();
    expect(parseSegmentAudience({ type: 'tags', tagIds: [] })).toBeNull();
    expect(parseSegmentAudience({ type: 'broadcast', broadcastId: 'b', retargetStatus: 'bogus' })).toBeNull();
    expect(
      parseSegmentAudience({ type: 'custom_field', customField: { fieldId: 'f', operator: 'drop', value: 'x' } }),
    ).toBeNull();
  });
});

describe('normaliseSegmentName', () => {
  it('trims, collapses spaces and enforces the length', () => {
    expect(normaliseSegmentName('  Read  but no reply ')).toBe('Read but no reply');
    expect(normaliseSegmentName('   ')).toBeNull();
    expect(normaliseSegmentName('x'.repeat(81))).toBeNull();
  });
});

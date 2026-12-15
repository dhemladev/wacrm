import { describe, expect, it } from 'vitest';
import { amountInWords, isValidGstin, parseBillingProfile, parseCompanySettings, stateName } from './gst';

describe('isValidGstin', () => {
  it('accepts a GSTIN with a correct checksum', () => {
    expect(isValidGstin('27AAPFU0939F1ZV')).toBe(true);
    expect(isValidGstin(' 27aapfu0939f1zv ')).toBe(true);
  });
  it('rejects a wrong checksum, bad shape or unknown state', () => {
    expect(isValidGstin('27AAPFU0939F1ZW')).toBe(false);
    expect(isValidGstin('27AAPFU0939F1Z')).toBe(false);
    expect(isValidGstin('99AAPFU0939F1ZV')).toBe(false);
    expect(isValidGstin('')).toBe(false);
  });
});

describe('amountInWords', () => {
  it('uses Indian numbering with paise', () => {
    expect(amountInWords(176882)).toBe('Rupees One Thousand Seven Hundred Sixty Eight and Eighty Two Paise Only');
    expect(amountInWords(1_23_45_678_00)).toBe(
      'Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight Only',
    );
    expect(amountInWords(10000)).toBe('Rupees One Hundred Only');
    expect(amountInWords(5)).toBe('Rupees Zero and Five Paise Only');
  });
});

describe('stateName', () => {
  it('names GST state codes', () => {
    expect(stateName('27')).toBe('Maharashtra (27)');
    expect(stateName(null)).toBe('—');
  });
});

describe('parseCompanySettings', () => {
  const ok = {
    legal_name: 'Telesure Pvt Ltd',
    gstin: '27aapfu0939f1zv',
    address: '1 Example Road, Mumbai 400001',
    invoice_prefix: 'tel',
  };
  it('derives state and PAN from the GSTIN', () => {
    const r = parseCompanySettings(ok);
    expect(r.ok && r.value).toMatchObject({
      gstin: '27AAPFU0939F1ZV',
      state_code: '27',
      pan: 'AAPFU0939F',
      invoice_prefix: 'TEL',
      sac_code: '998314',
    });
  });
  it('rejects missing or invalid details', () => {
    expect(parseCompanySettings({ ...ok, gstin: '27AAPFU0939F1ZW' }).ok).toBe(false);
    expect(parseCompanySettings({ ...ok, address: 'short' }).ok).toBe(false);
    expect(parseCompanySettings({ ...ok, sac_code: '12' }).ok).toBe(false);
  });
});

describe('parseBillingProfile', () => {
  it('takes the state from the GSTIN when given', () => {
    const r = parseBillingProfile({ legal_name: 'Acme', gstin: '27AAPFU0939F1ZV', state_code: '07' });
    expect(r.ok && r.value.state_code).toBe('27');
  });
  it('needs a state without a GSTIN', () => {
    expect(parseBillingProfile({ legal_name: 'Acme', state_code: '' }).ok).toBe(false);
    const r = parseBillingProfile({ legal_name: 'Acme', state_code: '07' });
    expect(r.ok && r.value).toMatchObject({ gstin: null, state_code: '07' });
  });
});

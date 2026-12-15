// GST helpers for invoices. Pure, unit-tested.

/** GST state / UT codes (first 2 digits of a GSTIN). */
export const GST_STATES: Record<string, string> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory',
};

export function stateName(code: string | null | undefined): string {
  return code ? (GST_STATES[code] ? `${GST_STATES[code]} (${code})` : code) : '—';
}

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHECKSUM_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** GSTIN format, a known state code and the checksum digit. */
export function isValidGstin(raw: string | null | undefined): boolean {
  const g = (raw ?? '').trim().toUpperCase();
  if (!GSTIN_RE.test(g) || !GST_STATES[g.slice(0, 2)]) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHECKSUM_CHARS.indexOf(g[i]);
    const product = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  const check = CHECKSUM_CHARS[(36 - (sum % 36)) % 36];
  return g[14] === check;
}

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven',
  'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function belowHundred(n: number): string {
  return n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
}

function belowThousand(n: number): string {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', rest ? belowHundred(rest) : ''].filter(Boolean).join(' ');
}

/** Whole number in Indian words: 1,23,45,678 → "One Crore Twenty Three Lakh …". */
function indianWords(n: number): string {
  if (n === 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(n / 1_00_00_000);
  const lakh = Math.floor((n % 1_00_00_000) / 1_00_000);
  const thousand = Math.floor((n % 1_00_000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(`${indianWords(crore)} Crore`);
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (rest) parts.push(belowThousand(rest));
  return parts.join(' ');
}

/** "Rupees One Thousand Seven Hundred Sixty Eight and Eighty Two Paise Only" */
export function amountInWords(paise: number): string {
  const rupees = Math.floor(paise / 100);
  const p = Math.round(paise % 100);
  return `Rupees ${indianWords(rupees)}${p ? ` and ${belowHundred(p)} Paise` : ''} Only`;
}

/** Validate Telesure's own invoice settings (admin form). */
export function parseCompanySettings(
  body: unknown,
): { ok: true; value: Record<string, string | null> } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid request' };
  const b = body as Record<string, unknown>;
  const s = (k: string) => (typeof b[k] === 'string' ? (b[k] as string).trim() : '');
  const legal = s('legal_name');
  if (legal.length < 2) return { ok: false, error: 'Legal name is required' };
  const gstin = s('gstin').toUpperCase();
  if (!isValidGstin(gstin)) return { ok: false, error: 'Enter a valid GSTIN' };
  const address = s('address');
  if (address.length < 10) return { ok: false, error: 'Registered address is required' };
  const prefix = s('invoice_prefix').toUpperCase() || 'TEL';
  if (!/^[A-Z0-9-]{1,10}$/.test(prefix)) return { ok: false, error: 'Invoice prefix: up to 10 letters, digits or -' };
  const sac = s('sac_code') || '998314';
  if (!/^\d{6}$/.test(sac)) return { ok: false, error: 'SAC code must be 6 digits' };
  const pan = s('pan').toUpperCase();
  if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) return { ok: false, error: 'Invalid PAN' };
  return {
    ok: true,
    value: {
      legal_name: legal,
      trade_name: s('trade_name') || null,
      gstin,
      pan: pan || gstin.slice(2, 12),
      address,
      state_code: gstin.slice(0, 2),
      email: s('email') || null,
      phone: s('phone') || null,
      invoice_prefix: prefix,
      sac_code: sac,
      invoice_notes: s('invoice_notes') || null,
    },
  };
}

/** Validate a client's billing details (Billing page). GSTIN optional. */
export function parseBillingProfile(
  body: unknown,
): { ok: true; value: Record<string, string | null> } | { ok: false; error: string } {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Invalid request' };
  const b = body as Record<string, unknown>;
  const s = (k: string) => (typeof b[k] === 'string' ? (b[k] as string).trim() : '');
  const legal = s('legal_name');
  if (legal.length < 2) return { ok: false, error: 'Company name is required' };
  const gstin = s('gstin').toUpperCase();
  if (gstin && !isValidGstin(gstin)) return { ok: false, error: 'That GSTIN is not valid' };
  const state = gstin ? gstin.slice(0, 2) : s('state_code');
  if (!state || !GST_STATES[state]) return { ok: false, error: 'Choose your state' };
  return {
    ok: true,
    value: {
      legal_name: legal,
      gstin: gstin || null,
      address: s('address') || null,
      state_code: state,
      email: s('email') || null,
    },
  };
}

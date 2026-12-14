// Money helpers. Amounts are stored as integer paise (₹1 = 100 paise).

/** "₹1,499.00" from 149900 paise. */
export function formatInrPaise(paise: number | null | undefined): string {
  const value = (paise ?? 0) / 100;
  return value.toLocaleString('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Parse a rupee amount typed by an admin ("1499", "1,499.50", "₹ 99")
 * into paise. Returns null for anything that isn't a non-negative
 * amount with at most 2 decimals.
 */
export function rupeesToPaise(input: unknown): number | null {
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) return null;
    return Math.round(input * 100);
  }
  if (typeof input !== 'string') return null;
  const cleaned = input.replace(/[₹,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ''] = cleaned.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

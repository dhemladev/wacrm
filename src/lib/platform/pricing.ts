// Meta per-message pricing (status webhooks) → the categories and
// regions of Telesure's rate card. Pure, unit-tested.
//
// Meta's status webhook carries, on sent / delivered / read:
//   pricing: { billable, pricing_model: 'PMP', category, type }
// category: marketing | marketing_lite | utility | authentication |
//           authentication_international | service | referral_conversion
// type:     regular | free_customer_service | free_entry_point

export interface MetaPricing {
  billable?: boolean;
  pricing_model?: string;
  category?: string;
  type?: string;
}

export type ChargeCategory = 'marketing' | 'utility' | 'authentication' | 'service' | 'free';
export type ChargeRegion = 'IN' | 'default';

export interface NormalisedCharge {
  category: ChargeCategory;
  billable: boolean;
  pricingType: string | null;
}

/** Statuses on which a message is charged: Meta bills delivered messages. */
export function isChargeableStatus(status: string): boolean {
  return status === 'delivered' || status === 'read';
}

export function normaliseMetaPricing(pricing: MetaPricing | null | undefined): NormalisedCharge | null {
  if (!pricing || typeof pricing.category !== 'string') return null;
  const type = typeof pricing.type === 'string' ? pricing.type : null;
  const freeType = type !== null && type.startsWith('free_');
  const raw = pricing.category.toLowerCase();
  let category: ChargeCategory;
  if (raw === 'marketing' || raw === 'marketing_lite') category = 'marketing';
  else if (raw === 'utility') category = 'utility';
  else if (raw === 'authentication' || raw === 'authentication_international') category = 'authentication';
  else if (raw === 'service') category = 'service';
  else category = 'free'; // referral_conversion and anything unknown are never charged
  const billable = pricing.billable === true && !freeType && category !== 'free';
  return { category, billable, pricingType: type };
}

/**
 * Rate-card region from the recipient. Meta's recipient_id is the
 * phone in digits ("919876543210"); a business-scoped user id (no
 * phone) falls back to the default region.
 */
export function regionForRecipient(recipientId: string | null | undefined): ChargeRegion {
  const digits = (recipientId ?? '').replace(/\D/g, '');
  return digits.length >= 11 && digits.startsWith('91') ? 'IN' : 'default';
}

// ============================================================
// Marketing Messages API for WhatsApp (Telesure R5 M1).
//
// MARKETING templates go to /{phone_number_id}/marketing_messages with
// product_policy CLOUD_API_FALLBACK: Meta delivers through the
// optimised marketing path once the business has accepted the terms,
// and through the Cloud API until then. Cloud API marketing sends stop
// on 13 Oct 2027. Pure helpers, plus one Graph read.
// ============================================================

export const MM_CLOUD_API_SUNSET = '2027-10-13';
export const MM_PRODUCT_POLICY = 'CLOUD_API_FALLBACK';

export type SendPath = 'cloud' | 'mm_api';

/** Template rows use 'Marketing'; Meta uses 'MARKETING'. */
export function isMarketingCategory(category: string | null | undefined): boolean {
  return typeof category === 'string' && category.toUpperCase() === 'MARKETING';
}

/**
 * The route Meta actually used, from the status webhook's pricing
 * category. Null for non-marketing traffic (we only track marketing).
 */
export function sendPathFromPricing(category: string | null | undefined): SendPath | null {
  const c = (category ?? '').toLowerCase();
  if (c === 'marketing_lite') return 'mm_api';
  if (c === 'marketing') return 'cloud';
  return null;
}

/** "Marketing templates are disabled on the Cloud API" — retry on /marketing_messages. */
export const MM_DISABLED_ON_CLOUD = 131063;
/** The person stopped marketing messages from this business. */
export const MM_USER_STOPPED_MARKETING = 131050;

/** Plain-language reasons for marketing-specific failures. */
const MM_ERROR_HINTS: Record<number, string> = {
  131049:
    'Meta held this marketing message back to protect the customer from too many marketing messages. Do not resend straight away; try again in a few days.',
  131066:
    'Meta did not deliver this marketing message (template quality or the max price you set). Improve the template or raise the price, and try later.',
  131050:
    'This customer has turned off marketing messages from your business on WhatsApp. They were marked as opted out.',
  131063:
    'Marketing templates are turned off for the Cloud API on this account; WACRM retries through the Marketing Messages API.',
  131064: 'Marketing sending is limited because of template classification problems. Check your templates in WhatsApp Manager.',
  131065: 'A max-price marketing message was sent to a country where max price is not available.',
  134100: 'Only marketing templates can use the Marketing Messages API.',
  134101: 'Meta is still syncing this template (up to 10 minutes after approval or first use). Try again shortly.',
  134102:
    'The template is not available on the Marketing Messages API yet. Check the onboarding status in Settings → WhatsApp.',
};

export function marketingFailureHint(code: number | null | undefined): string | null {
  return typeof code === 'number' ? (MM_ERROR_HINTS[code] ?? null) : null;
}

export type MmOnboardingStatus = 'ONBOARDED' | 'ELIGIBLE' | 'NOT_ELIGIBLE' | 'UNKNOWN' | string;

/** Days left until Cloud API marketing sends stop (negative once past). */
export function daysUntilSunset(now: Date = new Date()): number {
  return Math.ceil((Date.parse(`${MM_CLOUD_API_SUNSET}T00:00:00Z`) - now.getTime()) / 86_400_000);
}

/** Read the WABA's onboarding status from Meta. */
export async function fetchMmOnboardingStatus(
  apiBase: string,
  wabaId: string,
  accessToken: string,
): Promise<MmOnboardingStatus> {
  const res = await fetch(
    `${apiBase}/${encodeURIComponent(wabaId)}?fields=marketing_messages_onboarding_status`,
    { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000) },
  );
  const body = (await res.json().catch(() => ({}))) as {
    marketing_messages_onboarding_status?: unknown;
    error?: { message?: string };
  };
  if (!res.ok) throw new Error(body.error?.message ?? `Meta error ${res.status}`);
  const s = body.marketing_messages_onboarding_status;
  if (typeof s === 'string' && s) return s.toUpperCase();
  if (s && typeof s === 'object' && typeof (s as { status?: unknown }).status === 'string') {
    return String((s as { status: string }).status).toUpperCase();
  }
  return 'NOT_ELIGIBLE';
}

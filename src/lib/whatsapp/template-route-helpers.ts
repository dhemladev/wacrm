import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { requirePermission, type AccountContext } from '@/lib/auth/account';
import { decrypt } from '@/lib/whatsapp/encryption';
import { isCarouselPayload, type TemplatePayload } from '@/lib/whatsapp/template-validators';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { getT } from '@/lib/i18n/translate';
import { splitLinkDestinations } from '@/lib/links/short-links';
import { accountHasFeature } from '@/lib/platform/features';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import type { TemplateButton } from '@/types';

/**
 * Helpers for the /api/whatsapp/templates/* routes. Each returns its value
 * or a `response` the handler returns as-is; auth errors from `requireRole`
 * propagate to the handler's catch.
 */

const t = getT('Api');

type Failure = { ok: false; response: NextResponse };

/** WHATSAPP_TEMPLATES_DRY_RUN=true|1 skips every Meta call. */
export function isTemplatesDryRun(): boolean {
  return (
    process.env.WHATSAPP_TEMPLATES_DRY_RUN === 'true' ||
    process.env.WHATSAPP_TEMPLATES_DRY_RUN === '1'
  );
}

/** Require an admin caller and apply the whatsapp-admin rate limit. */
export async function requireTemplateAdmin(): Promise<
  { ok: true; ctx: AccountContext } | Failure
> {
  // Telesure R5: admins, or agents whose custom role can manage templates.
  const ctx = await requirePermission('templates_manage');

  const limit = checkRateLimit(
    `whatsapp-admin:${ctx.userId}`,
    RATE_LIMITS.whatsappAdmin
  );
  if (!limit.success) return { ok: false, response: rateLimitResponse(limit) };

  return { ok: true, ctx };
}

/** Parse the JSON request body as a TemplatePayload (400 on bad JSON). */
export async function readTemplatePayload(
  request: Request
): Promise<{ ok: true; payload: TemplatePayload } | Failure> {
  try {
    return { ok: true, payload: (await request.json()) as TemplatePayload };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: t('templates.invalidJsonBody') },
        { status: 400 }
      ),
    };
  }
}

/** message_templates columns copied verbatim from a TemplatePayload. */
export function templatePayloadColumns(payload: TemplatePayload) {
  // Tracked URL buttons carry their real destination in the payload;
  // it's stored apart from `buttons` (see migration 906).
  const { buttons, link_destinations } = splitLinkDestinations(payload.buttons);
  return {
    header_type: payload.header_type ?? null,
    header_content: payload.header_content ?? null,
    header_media_url: payload.header_media_url ?? null,
    header_handle: payload.header_handle ?? null,
    body_text: payload.body_text,
    footer_text: payload.footer_text ?? null,
    buttons,
    link_destinations,
    sample_values: payload.sample_values ?? null,
    carousel_cards: payload.carousel_cards?.length ? payload.carousel_cards : null,
  };
}

/**
 * Telesure plan check: tracked links need the click_tracking feature
 * and carousels the carousel feature. Returns a 403 response, or null
 * when allowed.
 */
export async function templateFeaturesDenied(
  accountId: string,
  payload: TemplatePayload,
): Promise<NextResponse | null> {
  const tracks = (payload.buttons ?? []).some((b) => b.type === 'URL' && Boolean(b.destination?.trim()));
  if (tracks && !(await accountHasFeature(accountId, 'click_tracking'))) {
    return NextResponse.json(
      { error: 'Click tracking is not included in your plan. Contact Telesure to upgrade.' },
      { status: 403 },
    );
  }
  if (isCarouselPayload(payload) && !(await accountHasFeature(accountId, 'carousel'))) {
    return NextResponse.json(
      { error: 'Carousel templates are not included in your plan. Contact Telesure to upgrade.' },
      { status: 403 },
    );
  }
  return resolveFormButtons(accountId, payload);
}

/**
 * Telesure R4: a Form (FLOW) button names one of our forms; Meta needs
 * that form's published flow id. Fills `flow_id` in place from the
 * account's own published form, so a browser can't point a button at
 * another account's flow. 400/403 when the form can't be used.
 */
async function resolveFormButtons(
  accountId: string,
  payload: TemplatePayload,
): Promise<NextResponse | null> {
  const flowButtons = (payload.buttons ?? []).filter(
    (b): b is Extract<TemplateButton, { type: 'FLOW' }> => b.type === 'FLOW',
  );
  if (flowButtons.length === 0) return null;
  if (!(await accountHasFeature(accountId, 'whatsapp_forms'))) {
    return NextResponse.json(
      { error: 'WhatsApp Forms are not included in your plan. Contact Telesure to upgrade.' },
      { status: 403 },
    );
  }
  for (const b of flowButtons) {
    const { data: form } = await supabaseAdmin()
      .from('whatsapp_forms')
      .select('name, status, meta_flow_id')
      .eq('id', b.form_id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!form) {
      return NextResponse.json({ error: 'The form on the Form button was not found.' }, { status: 400 });
    }
    if (form.status !== 'published' || !form.meta_flow_id) {
      return NextResponse.json(
        { error: `The form "${form.name}" is not published. Publish it on the Forms page first.` },
        { status: 400 },
      );
    }
    b.flow_id = form.meta_flow_id;
  }
  return null;
}

/** WABA id + decrypted token from whatsapp_config (400 if missing). */
export async function loadWabaCredentials(
  supabase: SupabaseClient,
  accountId: string
): Promise<{ ok: true; wabaId: string; accessToken: string } | Failure> {
  const { data: config, error: configError } = await supabase
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', accountId)
    .eq('is_default', true)
    .single();

  if (configError || !config) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: t('common.whatsappNotConfiguredConnect') },
        { status: 400 }
      ),
    };
  }

  if (!config.waba_id) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: t('common.wabaIdMissing') },
        { status: 400 }
      ),
    };
  }

  return {
    ok: true,
    wabaId: config.waba_id,
    accessToken: decrypt(config.access_token),
  };
}

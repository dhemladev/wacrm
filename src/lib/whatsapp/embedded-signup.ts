// ============================================================
// Telesure R6: self-serve WhatsApp connect (Meta Embedded Signup).
//
// Switched off until Telesure is a Meta Tech Provider: shown only when
// NEXT_PUBLIC_META_APP_ID, NEXT_PUBLIC_META_ES_CONFIG_ID and
// EMBEDDED_SIGNUP_ENABLED=true are set (and META_APP_SECRET on the
// server). The browser runs Facebook Login with the Embedded Signup
// configuration and sends us the one-time code plus the WABA and phone
// number IDs; the server swaps the code for a business token, subscribes
// our app to the WABA, registers the number with a generated PIN and
// saves it as the main number (or an extra number on the same WABA).
// ============================================================

import { randomInt } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { metaApiBase } from './meta-version';
import { listWabaPhoneNumbers, registerPhoneNumber, subscribeWabaToApp, verifyPhoneNumber } from './meta-api';
import { explainMetaError } from './meta-error-explain';
import { isNumericMetaId, phoneNumberBelongsToWaba } from './waba-pairing';
import { encrypt } from './encryption';
import { writeAudit } from '@/lib/audit/write';

export class SignupError extends Error {
  constructor(message: string, public status = 400, public step = 'save') {
    super(message);
  }
}

/** Public settings for the browser (no secrets). */
export function embeddedSignupPublicConfig(): { appId: string; configId: string; version: string } | null {
  const appId = process.env.NEXT_PUBLIC_META_APP_ID?.trim();
  const configId = process.env.NEXT_PUBLIC_META_ES_CONFIG_ID?.trim();
  if (!appId || !configId || !/^\d+$/.test(appId) || !/^\d+$/.test(configId)) return null;
  return { appId, configId, version: metaApiBase().split('/').pop() || 'v21.0' };
}

/** On only when every piece is configured and the switch is set. */
export function isEmbeddedSignupEnabled(): boolean {
  return process.env.EMBEDDED_SIGNUP_ENABLED === 'true' && Boolean(process.env.META_APP_SECRET) && embeddedSignupPublicConfig() !== null;
}

export function generatePin(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/** Swap the Embedded Signup code for a business integration token. */
export async function exchangeCodeForToken(code: string, fetcher: typeof fetch = fetch): Promise<string> {
  const appId = process.env.NEXT_PUBLIC_META_APP_ID ?? '';
  const secret = process.env.META_APP_SECRET ?? '';
  const url = new URL(`${metaApiBase()}/oauth/access_token`);
  url.searchParams.set('client_id', appId);
  url.searchParams.set('client_secret', secret);
  url.searchParams.set('code', code);
  let res: Response;
  try {
    res = await fetcher(url.toString(), { method: 'GET', signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new SignupError('Could not reach Meta. Try again.', 502, 'exchange');
  }
  const body = (await res.json().catch(() => null)) as { access_token?: string; error?: { message?: string } } | null;
  if (!res.ok || !body?.access_token) {
    throw new SignupError(`Meta did not accept the sign-in${body?.error?.message ? `: ${body.error.message}` : ''}. Start again.`, 400, 'exchange');
  }
  return body.access_token;
}

export interface SignupInput {
  code: string;
  wabaId: string;
  phoneNumberId: string;
}

export function parseSignupInput(raw: unknown): SignupInput {
  const b = (raw ?? {}) as Record<string, unknown>;
  const code = typeof b.code === 'string' ? b.code.trim() : '';
  const wabaId = typeof b.waba_id === 'string' ? b.waba_id.trim() : '';
  const phoneNumberId = typeof b.phone_number_id === 'string' ? b.phone_number_id.trim() : '';
  if (!code || code.length > 2000) throw new SignupError('The Facebook sign-in did not finish. Start again.', 400, 'login');
  if (!isNumericMetaId(wabaId) || !isNumericMetaId(phoneNumberId)) {
    throw new SignupError('Meta did not send the WhatsApp account details. Finish every step in the Facebook window.', 400, 'session');
  }
  return { code, wabaId, phoneNumberId };
}

export interface SignupResult {
  configId: string;
  isDefault: boolean;
  displayPhone: string | null;
  registered: boolean;
  registrationError: string | null;
}

export async function completeEmbeddedSignup(
  db: SupabaseClient,
  ctx: { accountId: string; userId: string },
  input: SignupInput,
  deps: { exchange?: typeof exchangeCodeForToken } = {},
): Promise<SignupResult> {
  const { accountId, userId } = ctx;
  const { wabaId, phoneNumberId } = input;

  const { data: elsewhere } = await db.from('whatsapp_config').select('account_id').eq('phone_number_id', phoneNumberId).neq('account_id', accountId).limit(1);
  if (elsewhere && elsewhere.length > 0) throw new SignupError('This number is already connected to another workspace.', 409, 'save');

  const { data: rows } = await db.from('whatsapp_config').select('id, waba_id, phone_number_id, is_default').eq('account_id', accountId);
  const current = (rows ?? []) as { id: string; waba_id: string | null; phone_number_id: string; is_default: boolean }[];
  const main = current.find((r) => r.is_default);
  if (main && main.waba_id && main.waba_id !== wabaId) {
    throw new SignupError(
      'Your workspace already uses a different WhatsApp Business Account. To switch, use "Move to a new WhatsApp Business Account".',
      409,
      'save',
    );
  }

  const token = await (deps.exchange ?? exchangeCodeForToken)(input.code);

  let displayPhone: string | null = null;
  try {
    const numbers = await listWabaPhoneNumbers({ wabaId, accessToken: token });
    if (!phoneNumberBelongsToWaba(numbers, phoneNumberId)) throw new SignupError('Meta sent a number that is not in this WhatsApp Business Account.', 400, 'verify');
    const info = await verifyPhoneNumber({ phoneNumberId, accessToken: token });
    displayPhone = info.display_phone_number?.slice(0, 32) ?? null;
  } catch (err) {
    if (err instanceof SignupError) throw err;
    throw new SignupError(explainMetaError(err, 'verify_number', { wabaId, phoneNumberId }).summary, 400, 'verify');
  }
  try {
    await subscribeWabaToApp({ wabaId, accessToken: token });
  } catch (err) {
    throw new SignupError(explainMetaError(err, 'subscribe_waba', { wabaId }).summary, 400, 'subscribe');
  }

  const pin = generatePin();
  let registrationError: string | null = null;
  try {
    await registerPhoneNumber({ phoneNumberId, accessToken: token, pin });
  } catch (err) {
    registrationError = explainMetaError(err, 'register', { wabaId, phoneNumberId }).summary;
  }

  const now = new Date().toISOString();
  const encryptedToken = encrypt(token);
  const row = {
    phone_number_id: phoneNumberId,
    waba_id: wabaId,
    access_token: encryptedToken,
    two_step_pin: registrationError ? null : encrypt(pin),
    display_phone: displayPhone,
    status: registrationError ? 'disconnected' : 'connected',
    connected_at: registrationError ? null : now,
    registered_at: registrationError ? null : now,
    subscribed_apps_at: now,
    last_registration_error: registrationError,
    updated_at: now,
  };

  const same = current.find((r) => r.phone_number_id === phoneNumberId);
  let configId: string;
  let isDefault: boolean;
  if (same) {
    const { error } = await db.from('whatsapp_config').update(row).eq('id', same.id).eq('account_id', accountId);
    if (error) throw new SignupError('Could not save the number.', 500, 'save');
    configId = same.id;
    isDefault = same.is_default;
  } else {
    const { data, error } = await db
      .from('whatsapp_config')
      .insert({ ...row, account_id: accountId, user_id: userId, is_default: !main })
      .select('id')
      .single();
    if (error || !data) {
      const hint = (error as { hint?: string } | null)?.hint;
      if (hint === 'plan_limit_numbers' || hint === 'numbers_same_waba') throw new SignupError(error!.message, 400, 'save');
      throw new SignupError('Could not save the number.', 500, 'save');
    }
    configId = (data as { id: string }).id;
    isDefault = !main;
  }
  // All numbers on a WABA share its token.
  await db.from('whatsapp_config').update({ access_token: encryptedToken, updated_at: now }).eq('account_id', accountId).eq('waba_id', wabaId);

  await db.from('embedded_signup_attempts').insert({ account_id: accountId, user_id: userId, status: 'completed', step: 'done', waba_id: wabaId, phone_number_id: phoneNumberId });
  await writeAudit(db, {
    accountId,
    actorId: userId,
    action: 'whatsapp.connected_self_serve',
    targetType: 'whatsapp_config',
    targetId: configId,
    summary: `Connected ${displayPhone ?? phoneNumberId} with Facebook`,
    details: { waba_id: wabaId, main: isDefault, registered: !registrationError },
  });
  return { configId, isDefault, displayPhone, registered: !registrationError, registrationError };
}

/**
 * Build the Meta `components` array used by POST /{phone_number_id}/messages
 * when sending an APPROVED template.
 *
 * Distinct from `template-components.ts` — that module builds the
 * `components` for TEMPLATE CREATION (where you describe headers,
 * footers, buttons, examples). This module builds the per-send
 * `components` (where you fill in variable values and supply the
 * actual media link or button URL suffix for THIS specific delivery).
 *
 * Auto-fills as much as possible from the template row so callers
 * only need to supply values for the variable-bearing fields:
 *
 *   - Static IMAGE/VIDEO/DOCUMENT headers ride along automatically
 *     using the template's `header_media_url` (or `header_handle`).
 *     Meta requires the media component on every send even though
 *     the URL hasn't changed since approval.
 *   - TEXT headers with `{{1}}` (or one named variable) need
 *     `headerText` from the caller.
 *   - Body variables come in as `body: string[]`, in
 *     `extractTemplateVariables` order. Named variables
 *     (`{{customer_name}}`) are sent with their `parameter_name`.
 *   - URL buttons with `{{1}}` need `buttonUrlParams[i]` keyed by
 *     button index. URL buttons without variables, plus QUICK_REPLY
 *     and PHONE_NUMBER buttons, don't need send-time parameters.
 *   - COPY_CODE buttons need the actual code to display. We fall
 *     back to the template's `example` value if the caller doesn't
 *     override — that matches the most common use case (a static
 *     promo code) without forcing UI work.
 *
 * Validation throws here (not at the Meta API boundary) so a missing
 * sample surfaces as "Header text variable {{1}} requires a value",
 * not a 400 from Meta that doesn't say which field broke.
 */

import type { CarouselCard, MessageTemplate, TemplateButton } from '@/types';
import {
  extractTemplateVariables,
  extractVariableIndices,
  isNamedVariable,
} from './template-validators';
import { getT } from '@/lib/i18n/translate';
import { makeFlowToken } from '@/lib/forms/form-schema';

const t = getT('Validation.templates');

export interface SendTimeParams {
  /**
   * Values for the body variables, in `extractTemplateVariables` order:
   * {{1}}, {{2}}, … or named variables sorted by name.
   */
  body?: string[];
  /** Value for TEXT-header {{1}}, when the header has a variable. */
  headerText?: string;
  /** Override the template's static media URL for this send. */
  headerMediaUrl?: string;
  /** Alternative: send the media by Meta media id (from prior upload). */
  headerMediaId?: string;
  /**
   * Per-button overrides keyed by the button's index in the
   * template's `buttons` array. Used for URL buttons with a {{1}}
   * suffix and for COPY_CODE buttons whose example you want to
   * override at send time.
   */
  buttonParams?: Record<number, string>;
  /**
   * Carousel templates: per-card overrides, by card index. Anything
   * left out falls back to the card as saved (its media, its sample
   * text values, its URL example).
   */
  cards?: CarouselSendParams[];
}

export interface CarouselSendParams {
  /** Media link for this card (already resolved for Meta). */
  mediaUrl?: string;
  mediaId?: string;
  body?: string[];
  buttonParams?: Record<number, string>;
}

export type MetaSendComponent =
  | { type: 'header'; parameters: MetaSendParameter[] }
  | { type: 'body'; parameters: MetaSendParameter[] }
  | {
      type: 'carousel';
      cards: { card_index: number; components: MetaSendComponent[] }[];
    }
  | {
      type: 'button';
      sub_type: 'url' | 'quick_reply' | 'copy_code' | 'flow';
      index: string;
      parameters: MetaSendParameter[];
    };

type MetaSendParameter =
  | { type: 'text'; text: string; parameter_name?: string }
  | { type: 'image'; image: { link?: string; id?: string } }
  | { type: 'video'; video: { link?: string; id?: string } }
  | { type: 'document'; document: { link?: string; id?: string } }
  | { type: 'coupon_code'; coupon_code: string }
  | { type: 'payload'; payload: string }
  | { type: 'action'; action: { flow_token: string } };

function buildHeaderComponent(
  template: MessageTemplate,
  params: SendTimeParams,
): MetaSendComponent | null {
  const headerType = template.header_type;
  if (!headerType) return null;

  if (headerType === 'text') {
    // TEXT header with {{1}} → need a value. Static text headers
    // (no variables) just ride along inside the template itself; no
    // header component required on send.
    const [key] = extractTemplateVariables(template.header_content ?? '');
    if (!key) return null;
    const value = params.headerText;
    if (!value || !value.trim()) {
      throw new Error(
        t('headerTextValueRequired', { var: `{{${key}}}` }),
      );
    }
    return {
      type: 'header',
      parameters: [textParameter(key, value)],
    };
  }

  // image / video / document — Meta requires the media component on
  // every send. Prefer the caller's explicit override; fall back to the
  // template's stored URL.
  //
  // NOTE: `template.header_handle` is intentionally NOT used here. It's a
  // Resumable-Upload handle that's only valid as the *creation-time*
  // sample (`example.header_handle`); it is NOT a reusable send-time
  // media id, and passing it as `{ id }` makes Meta reject the send. Only
  // an explicit `headerMediaId` (a real /media upload id) is honored.
  const link = params.headerMediaUrl ?? template.header_media_url;
  const id = params.headerMediaId;
  if (!link && !id) {
    throw new Error(
      t('mediaHeaderSendSource', { type: headerType }),
    );
  }
  const mediaPayload: { link?: string; id?: string } = id ? { id } : { link };
  return {
    type: 'header',
    parameters: [
      headerType === 'image'
        ? { type: 'image', image: mediaPayload }
        : headerType === 'video'
          ? { type: 'video', video: mediaPayload }
          : { type: 'document', document: mediaPayload },
    ],
  };
}

function buildBodyComponent(
  template: MessageTemplate,
  params: SendTimeParams,
): MetaSendComponent | null {
  const keys = extractTemplateVariables(template.body_text);
  const varCount = keys.length;
  const body = params.body ?? [];
  if (varCount === 0 && body.length === 0) return null;
  if (body.length < varCount) {
    throw new Error(
      t('bodyValuesMissing', { count: varCount, got: body.length }),
    );
  }
  // Trim to the variable count — extra values are dropped silently so
  // a legacy caller that passes too many doesn't error out.
  const values = body.slice(0, varCount);
  return {
    type: 'body',
    parameters: values.map((text, i) => textParameter(keys[i], String(text))),
  };
}

/** A text parameter, carrying `parameter_name` for a NAMED variable. */
function textParameter(key: string, text: string): MetaSendParameter {
  return isNamedVariable(key)
    ? { type: 'text', parameter_name: key, text }
    : { type: 'text', text };
}

function buttonNeedsSendParam(
  button: TemplateButton,
  override: string | undefined,
): boolean {
  switch (button.type) {
    case 'URL':
      return extractVariableIndices(button.url).length > 0;
    case 'COPY_CODE':
      // We always emit a button param for COPY_CODE so the customer
      // gets a real code (either the caller's override or the
      // template's example as a default).
      return true;
    case 'QUICK_REPLY':
    case 'PHONE_NUMBER':
      return override !== undefined;
    case 'FLOW':
      // Always: the flow_token is how the reply finds its form.
      return true;
  }
}

function buildButtonComponent(
  button: TemplateButton,
  index: number,
  override: string | undefined,
): MetaSendComponent | null {
  if (!buttonNeedsSendParam(button, override)) return null;

  switch (button.type) {
    case 'URL': {
      // Each URL button is its own component with sub_type=url and
      // the button's index in the template's buttons array.
      if (!override || !override.trim()) {
        throw new Error(
          t('urlButtonParamRequired', { n: index + 1, var: '{{1}}', index }),
        );
      }
      return {
        type: 'button',
        sub_type: 'url',
        index: String(index),
        parameters: [{ type: 'text', text: override }],
      };
    }
    case 'COPY_CODE': {
      const code = override?.trim() || button.example;
      return {
        type: 'button',
        sub_type: 'copy_code',
        index: String(index),
        parameters: [{ type: 'coupon_code', coupon_code: code }],
      };
    }
    case 'QUICK_REPLY': {
      // Only included when the caller explicitly overrides the
      // payload (rare — usually QR buttons use their default text).
      return {
        type: 'button',
        sub_type: 'quick_reply',
        index: String(index),
        parameters: [{ type: 'payload', payload: override! }],
      };
    }
    case 'PHONE_NUMBER':
      // PHONE_NUMBER buttons never accept send-time params per Meta —
      // return null even if an override snuck through.
      return null;
    case 'FLOW':
      return {
        type: 'button',
        sub_type: 'flow',
        index: String(index),
        parameters: [{ type: 'action', action: { flow_token: makeFlowToken(button.form_id) } }],
      };
  }
}

/**
 * Build the full `components` array for the send-message payload.
 * Returns an empty array when the template is fully static (no
 * variables, no media header), which is a valid Meta request.
 */
/**
 * Media-card carousel (Telesure R2 M3): Meta needs every card on every
 * send — its media, its text values when the card text has variables,
 * a payload for each quick reply and the {{1}} value of dynamic URL
 * buttons. Defaults come from the card as saved.
 */
function buildCarouselComponent(
  cards: CarouselCard[],
  params: SendTimeParams,
): MetaSendComponent {
  return {
    type: 'carousel',
    cards: cards.map((card, cardIndex) => {
      const override = params.cards?.[cardIndex] ?? {};
      const components: MetaSendComponent[] = [];

      const link = override.mediaUrl ?? card.media_url;
      const id = override.mediaId;
      if (!link && !id) {
        throw new Error(t('mediaHeaderSendSource', { type: card.header_type }));
      }
      const media: { link?: string; id?: string } = id ? { id } : { link };
      components.push({
        type: 'header',
        parameters: [
          card.header_type === 'video'
            ? { type: 'video', video: media }
            : { type: 'image', image: media },
        ],
      });

      const keys = extractTemplateVariables(card.body_text ?? '');
      if (keys.length > 0) {
        const values = override.body ?? card.body_examples ?? [];
        if (values.length < keys.length || values.slice(0, keys.length).some((v) => !String(v ?? '').trim())) {
          throw new Error(t('bodyValuesMissing', { count: keys.length, got: values.length }));
        }
        components.push({
          type: 'body',
          parameters: keys.map((key, i) => textParameter(key, String(values[i]))),
        });
      }

      card.buttons.forEach((button, index) => {
        const value = override.buttonParams?.[index];
        if (button.type === 'QUICK_REPLY') {
          components.push({
            type: 'button',
            sub_type: 'quick_reply',
            index: String(index),
            parameters: [{ type: 'payload', payload: value?.trim() || button.text }],
          });
        } else if (button.type === 'URL' && extractVariableIndices(button.url).length > 0) {
          const text = value?.trim() || button.example?.trim();
          if (!text) {
            throw new Error(t('urlButtonParamRequired', { n: index + 1, var: '{{1}}', index }));
          }
          components.push({
            type: 'button',
            sub_type: 'url',
            index: String(index),
            parameters: [{ type: 'text', text }],
          });
        }
      });

      return { card_index: cardIndex, components };
    }),
  };
}

export function buildSendComponents(
  template: MessageTemplate,
  params: SendTimeParams = {},
): MetaSendComponent[] {
  if (template.carousel_cards && template.carousel_cards.length > 0) {
    const out: MetaSendComponent[] = [];
    const body = buildBodyComponent(template, params);
    if (body) out.push(body);
    out.push(buildCarouselComponent(template.carousel_cards, params));
    return out;
  }

  const out: MetaSendComponent[] = [];
  const header = buildHeaderComponent(template, params);
  if (header) out.push(header);
  const body = buildBodyComponent(template, params);
  if (body) out.push(body);
  if (template.buttons?.length) {
    template.buttons.forEach((btn, i) => {
      const override = params.buttonParams?.[i];
      const component = buildButtonComponent(btn, i, override);
      if (component) out.push(component);
    });
  }
  return out;
}

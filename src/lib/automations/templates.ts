import type {
  AutomationStepConfig,
  AutomationStepType,
  AutomationTriggerConfig,
  AutomationTriggerType,
} from '@/types'
import { getT } from '@/lib/i18n/translate'

export type TemplateSlug =
  | 'welcome_message'
  | 'out_of_office'
  | 'lead_qualifier'
  | 'follow_up_reminder'
  | 'store_order_confirmation'
  | 'store_cod_confirmation'
  | 'store_shipping_update'
  | 'store_delivered'
  | 'store_order_cancelled'
  | 'store_abandoned_cart'

export interface TemplateStepSeed {
  step_type: AutomationStepType
  step_config: AutomationStepConfig
  branch?: 'yes' | 'no' | null
  /** Index (within this seed list) of the Condition parent, if nested. */
  parent_index?: number | null
}

export interface AutomationTemplateDefinition {
  slug: TemplateSlug
  name: string
  description: string
  trigger_type: AutomationTriggerType
  trigger_config: AutomationTriggerConfig
  steps: TemplateStepSeed[]
}

const t = getT('StarterAutomations')

/** Comma-separated keyword list from the catalogue → trimmed array. */
function keywords(key: string): string[] {
  return t(key)
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
}

type StarterSlug = 'welcome_message' | 'out_of_office' | 'lead_qualifier' | 'follow_up_reminder'

const STARTER_TEMPLATES: Record<StarterSlug, AutomationTemplateDefinition> = {
  welcome_message: {
    slug: 'welcome_message',
    name: t('welcome_message.name'),
    description: t('welcome_message.description'),
    // first_inbound_message (added in PR #33) catches both brand-new
    // contacts AND manually-added/imported contacts on their first-ever
    // reply, which is what a user setting up a "welcome" automation
    // almost always wants. new_contact_created would miss the
    // manually-imported case.
    trigger_type: 'first_inbound_message',
    trigger_config: {},
    steps: [
      {
        step_type: 'send_message',
        step_config: {
          text: t('welcome_message.text'),
        },
      },
      {
        step_type: 'add_tag',
        step_config: { tag_id: '' },
      },
    ],
  },
  out_of_office: {
    slug: 'out_of_office',
    name: t('out_of_office.name'),
    description: t('out_of_office.description'),
    trigger_type: 'new_message_received',
    trigger_config: {},
    steps: [
      {
        step_type: 'condition',
        step_config: {
          subject: 'time_of_day',
          operand: '18:00-09:00',
        },
      },
      {
        step_type: 'send_message',
        step_config: {
          text: t('out_of_office.text'),
        },
        parent_index: 0,
        branch: 'yes',
      },
    ],
  },
  lead_qualifier: {
    slug: 'lead_qualifier',
    name: t('lead_qualifier.name'),
    description: t('lead_qualifier.description'),
    trigger_type: 'keyword_match',
    trigger_config: {
      keywords: keywords('lead_qualifier.keywords'),
      match_type: 'contains',
    },
    steps: [
      {
        step_type: 'send_message',
        step_config: {
          text: t('lead_qualifier.text'),
        },
      },
      {
        step_type: 'wait',
        step_config: { amount: 10, unit: 'minutes' },
      },
      {
        step_type: 'assign_conversation',
        step_config: { mode: 'round_robin' },
      },
    ],
  },
  follow_up_reminder: {
    slug: 'follow_up_reminder',
    name: t('follow_up_reminder.name'),
    description: t('follow_up_reminder.description'),
    trigger_type: 'new_message_received',
    trigger_config: {},
    steps: [
      {
        step_type: 'wait',
        step_config: { amount: 1, unit: 'days' },
      },
      {
        step_type: 'send_message',
        step_config: {
          text: t('follow_up_reminder.text'),
        },
      },
    ],
  },
}

/**
 * Telesure R3 store recipes: one template step pre-filled with the
 * order values; the client picks their approved template in the builder
 * (picking it keeps only the values that template has variables for).
 */
function storeRecipe(
  slug: TemplateSlug,
  trigger: AutomationTriggerType,
  variables: Record<string, string>,
): AutomationTemplateDefinition {
  return {
    slug,
    name: t(`${slug}.name`),
    description: t(`${slug}.description`),
    trigger_type: trigger,
    trigger_config: {},
    steps: [{ step_type: 'send_template', step_config: { template_name: '', variables } }],
  }
}

export const AUTOMATION_TEMPLATES: Record<TemplateSlug, AutomationTemplateDefinition> = {
  ...STARTER_TEMPLATES,
  store_order_confirmation: storeRecipe('store_order_confirmation', 'order_placed', {
    '1': '{{vars.customer_name}}',
    '2': '{{vars.order_number}}',
    '3': '{{vars.total}}',
  }),
  store_cod_confirmation: storeRecipe('store_cod_confirmation', 'cod_order_placed', {
    '1': '{{vars.customer_name}}',
    '2': '{{vars.order_number}}',
    '3': '{{vars.total}}',
  }),
  store_shipping_update: storeRecipe('store_shipping_update', 'order_shipped', {
    '1': '{{vars.customer_name}}',
    '2': '{{vars.order_number}}',
    '3': '{{vars.tracking_url}}',
  }),
  store_delivered: storeRecipe('store_delivered', 'order_delivered', {
    '1': '{{vars.customer_name}}',
    '2': '{{vars.order_number}}',
  }),
  store_order_cancelled: storeRecipe('store_order_cancelled', 'order_cancelled', {
    '1': '{{vars.customer_name}}',
    '2': '{{vars.order_number}}',
  }),
  store_abandoned_cart: storeRecipe('store_abandoned_cart', 'cart_abandoned', {
    '1': '{{vars.customer_name}}',
    '2': '{{vars.items}}',
    '3': '{{vars.checkout_url}}',
  }),
}

export const STORE_RECIPES: TemplateSlug[] = [
  'store_order_confirmation',
  'store_cod_confirmation',
  'store_shipping_update',
  'store_delivered',
  'store_order_cancelled',
  'store_abandoned_cart',
]

export function getTemplate(slug: string): AutomationTemplateDefinition | null {
  return AUTOMATION_TEMPLATES[slug as TemplateSlug] ?? null
}

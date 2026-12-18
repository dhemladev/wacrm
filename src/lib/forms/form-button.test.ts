import { describe, expect, it } from 'vitest';
import { buildSendComponents } from '@/lib/whatsapp/template-send-builder';
import { buildMetaTemplatePayload } from '@/lib/whatsapp/template-components';
import { validateButtons } from '@/lib/whatsapp/template-validators';
import { formIdFromToken } from './form-schema';
import type { MessageTemplate, TemplateButton } from '@/types';

const FORM_ID = '6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
const flowButton: TemplateButton = { type: 'FLOW', text: 'Book a demo', form_id: FORM_ID, flow_id: '1234567890' };

describe('template Form (FLOW) button', () => {
  it('is created with the published flow id', () => {
    const payload = buildMetaTemplatePayload({
      name: 'demo_invite',
      category: 'Marketing',
      language: 'en',
      body_text: 'Book your free demo.',
      buttons: [flowButton],
    } as Parameters<typeof buildMetaTemplatePayload>[0]);
    const buttons = payload.components.find((c) => c.type === 'BUTTONS')?.buttons;
    expect(buttons).toEqual([{ type: 'FLOW', text: 'Book a demo', flow_id: '1234567890', flow_action: 'navigate' }]);
  });

  it('carries a flow token naming the form on every send', () => {
    const template = { body_text: 'Book your free demo.', buttons: [{ type: 'QUICK_REPLY', text: 'Later' }, flowButton] } as unknown as MessageTemplate;
    const components = buildSendComponents(template, {});
    const button = components.find((c) => c.type === 'button') as {
      sub_type: string;
      index: string;
      parameters: { type: string; action: { flow_token: string } }[];
    };
    expect(button).toMatchObject({ sub_type: 'flow', index: '1' });
    expect(formIdFromToken(button.parameters[0].action.flow_token)).toBe(FORM_ID);
  });

  it('allows one Form button and needs a form', () => {
    expect(() => validateButtons([flowButton])).not.toThrow();
    expect(() => validateButtons([flowButton, { ...flowButton }])).toThrow();
    expect(() => validateButtons([{ type: 'FLOW', text: 'Open', form_id: '' }])).toThrow();
  });
});

import { describe, expect, it } from 'vitest';
import {
  buildFlowJson,
  coerceFields,
  fieldIdFromLabel,
  formIdFromToken,
  formVars,
  makeFlowToken,
  parseNfmReply,
  readAnswers,
  replySummary,
  validateForm,
  type FormDefinition,
} from './form-schema';
import { responsesCsv } from './manage';

const FORM_ID = '6f1c2d3e-4a5b-4c6d-8e9f-0a1b2c3d4e5f';

const form = (over: Partial<FormDefinition> = {}): FormDefinition => ({
  name: 'Demo booking',
  title: 'Book a demo',
  intro: 'Takes 20 seconds.',
  submit_label: 'Book',
  fields: [
    { id: 'full_name', type: 'text', label: 'Your name', required: true, saveTo: 'name' },
    { id: 'email', type: 'email', label: 'Email', required: false, saveTo: 'email' },
    { id: 'city', type: 'dropdown', label: 'City', required: true, options: ['Mumbai', 'Delhi'] },
    { id: 'interests', type: 'checkbox', label: 'Interested in', required: false, options: ['CRM', 'Ads', 'Bots'] },
    { id: 'day', type: 'date', label: 'Preferred day', required: false },
    { id: 'consent', type: 'optin', label: 'Send me updates on WhatsApp', required: true },
  ],
  ...over,
});

describe('validateForm (Meta limits before Meta)', () => {
  it('accepts a good form', () => {
    expect(validateForm(form())).toEqual([]);
  });

  it('finds missing and too-long parts, by question number', () => {
    const issues = validateForm(
      form({
        name: '',
        submit_label: 'x'.repeat(36),
        fields: [
          { id: 'a', type: 'text', label: 'This label is far too long', required: false },
          { id: 'a', type: 'radio', label: 'Pick', required: false, options: [] },
          { id: 'b', type: 'dropdown', label: 'City', required: false, options: ['Pune', 'pune', '', 'y'.repeat(31)] },
          { id: '9bad', type: 'number', label: 'Age', required: false, saveTo: 'email' },
        ],
      }),
    ).map((i) => `${i.code}${i.field ? `@${i.field}` : ''}`);
    expect(issues).toEqual(
      expect.arrayContaining([
        'nameRequired',
        'submitTooLong',
        'labelTooLong@1',
        'duplicateFieldId@2',
        'needsOptions@2',
        'duplicateOption@3',
        'optionEmpty@3',
        'optionTooLong@3',
        'badFieldId@4',
        'badSaveTo@4',
      ]),
    );
  });

  it('limits questions and consent boxes', () => {
    const many = Array.from({ length: 21 }, (_, i) => ({ id: `q${i}`, type: 'text' as const, label: 'Q', required: false }));
    expect(validateForm(form({ fields: many })).map((i) => i.code)).toContain('tooManyFields');
    const optins = Array.from({ length: 6 }, (_, i) => ({ id: `o${i}`, type: 'optin' as const, label: 'OK', required: false }));
    expect(validateForm(form({ fields: optins })).map((i) => i.code)).toContain('tooManyOptins');
  });
});

describe('buildFlowJson', () => {
  it('makes one terminal screen with components and a complete footer', () => {
    const json = buildFlowJson(form()) as {
      version: string;
      screens: { id: string; title: string; terminal: boolean; layout: { children: Record<string, unknown>[] } }[];
    };
    expect(json.version).toBe('7.3');
    expect(json.screens).toHaveLength(1);
    const screen = json.screens[0];
    expect(screen).toMatchObject({ id: 'FORM', title: 'Book a demo', terminal: true });
    const kids = screen.layout.children;
    expect(kids[0]).toEqual({ type: 'TextBody', text: 'Takes 20 seconds.' });
    expect(kids[1]).toMatchObject({ type: 'TextInput', name: 'full_name', 'input-type': 'text', required: true });
    expect(kids[2]).toMatchObject({ type: 'TextInput', 'input-type': 'email' });
    expect(kids[3]).toMatchObject({
      type: 'Dropdown',
      'data-source': [
        { id: 'o1', title: 'Mumbai' },
        { id: 'o2', title: 'Delhi' },
      ],
    });
    expect(kids[4]).toMatchObject({ type: 'CheckboxGroup' });
    expect(kids[5]).toMatchObject({ type: 'DatePicker', name: 'day' });
    expect(kids[6]).toMatchObject({ type: 'OptIn', name: 'consent' });
    expect(kids[7]).toEqual({
      type: 'Footer',
      label: 'Book',
      'on-click-action': {
        name: 'complete',
        payload: {
          full_name: '${form.full_name}',
          email: '${form.email}',
          city: '${form.city}',
          interests: '${form.interests}',
          day: '${form.day}',
          consent: '${form.consent}',
        },
      },
    });
    // No Form wrapper (optional since Flow JSON 4.0).
    expect(kids.some((k) => k.type === 'Form')).toBe(false);
  });

  it('falls back to the form name for the title and skips an empty intro', () => {
    const json = buildFlowJson(form({ title: '', intro: '  ' })) as { screens: { title: string; layout: { children: { type: string }[] } }[] };
    expect(json.screens[0].title).toBe('Demo booking');
    expect(json.screens[0].layout.children[0].type).toBe('TextInput');
  });
});

describe('tokens and replies', () => {
  it('round-trips the form id through the flow token', () => {
    const token = makeFlowToken(FORM_ID, 'abc123');
    expect(token).toBe(`wf:${FORM_ID}:abc123`);
    expect(formIdFromToken(token)).toBe(FORM_ID);
    expect(formIdFromToken(makeFlowToken(FORM_ID))).toBe(FORM_ID);
    expect(formIdFromToken('unused')).toBeNull();
    expect(formIdFromToken('wf:not-a-uuid:abc')).toBeNull();
    expect(formIdFromToken(`wf:${FORM_ID}:bad token!`)).toBeNull();
  });

  it('reads the nfm_reply answers back into text', () => {
    const parsed = parseNfmReply(
      JSON.stringify({
        flow_token: makeFlowToken(FORM_ID, 'x1'),
        full_name: 'Asha Rao',
        email: 'asha@example.in',
        city: 'o2',
        interests: ['o1', 'o3'],
        day: '2026-12-24',
        consent: true,
      }),
    )!;
    expect(parsed.formId).toBe(FORM_ID);
    const f = form();
    const answers = readAnswers(f.fields, parsed.raw);
    expect(answers).toEqual({
      full_name: 'Asha Rao',
      email: 'asha@example.in',
      city: 'Delhi',
      interests: ['CRM', 'Bots'],
      day: '2026-12-24',
      consent: true,
    });
    expect(replySummary(f.name, f.fields, answers)).toBe(
      '📋 Demo booking\nYour name: Asha Rao\nEmail: asha@example.in\nCity: Delhi\nInterested in: CRM, Bots\nPreferred day: 2026-12-24\nSend me updates on WhatsApp: Yes',
    );
    expect(formVars(f, answers)).toMatchObject({ form_name: 'Demo booking', city: 'Delhi', interests: 'CRM, Bots', consent: 'Yes' });
  });

  it('ignores junk replies', () => {
    expect(parseNfmReply('not json')).toBeNull();
    expect(parseNfmReply('[1,2]')).toBeNull();
    expect(parseNfmReply('{"a":1}')).toMatchObject({ token: null, formId: null });
  });
});

describe('helpers', () => {
  it('makes unique question keys from labels', () => {
    expect(fieldIdFromLabel('Your City?', [])).toBe('your_city');
    expect(fieldIdFromLabel('Your City?', ['your_city'])).toBe('your_city_2');
    expect(fieldIdFromLabel('123 go', [])).toBe('q_123_go');
    expect(fieldIdFromLabel('???', [])).toBe('question');
  });

  it('coerces untrusted builder JSON', () => {
    const fields = coerceFields([{ id: 'a', type: 'hack', label: 'A', required: 'yes', options: ['x'] }, null]);
    expect(fields[0]).toEqual({ id: 'a', type: 'text', label: 'A', required: false });
    expect(fields[1]).toMatchObject({ id: '', type: 'text' });
    expect(coerceFields('nope')).toEqual([]);
  });

  it('exports CSV safely', () => {
    const csv = responsesCsv(
      [{ id: 'name', label: 'Name' }, { id: 'tags', label: 'Tags' }],
      [{ created_at: '2026-12-18', answers: { name: '=HYPERLINK("x")', tags: ['a', 'b'] }, contact: { name: 'Asha', phone: '919876543210' } }],
    );
    expect(csv.startsWith('\uFEFF"Submitted at","Contact name","Phone","Name","Tags"')).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"a, b"');
  });
});

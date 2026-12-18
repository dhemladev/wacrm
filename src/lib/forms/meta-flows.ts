// ============================================================
// Meta WhatsApp Flows management API (Telesure R4 M1). Server only.
//
//   create     POST   /{WABA_ID}/flows        {name, categories, flow_json}
//   update     POST   /{FLOW_ID}/assets       multipart: file=flow.json, asset_type=FLOW_JSON
//   rename     POST   /{FLOW_ID}              {name, categories}
//   publish    POST   /{FLOW_ID}/publish
//   deprecate  POST   /{FLOW_ID}/deprecate
//   delete     DELETE /{FLOW_ID}              (drafts only)
//   status     GET    /{FLOW_ID}?fields=id,name,status,validation_errors
// ============================================================

import { MetaApiError } from '@/lib/whatsapp/meta-api';
import { metaApiBase } from '@/lib/whatsapp/meta-version';

export interface FlowValidationError {
  error?: string;
  error_type?: string;
  message?: string;
  line_start?: number;
  column_start?: number;
}

export interface FlowStatus {
  id: string;
  name?: string;
  status?: 'DRAFT' | 'PUBLISHED' | 'DEPRECATED' | 'BLOCKED' | 'THROTTLED';
  validation_errors?: FlowValidationError[];
}

interface GraphErrorBody {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
    type?: string;
    fbtrace_id?: string;
    error_user_title?: string;
    error_user_msg?: string;
    error_data?: { details?: string };
  };
}

async function graph<T>(
  path: string,
  accessToken: string,
  init: { method: 'GET' | 'POST' | 'DELETE'; json?: unknown; form?: FormData },
): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` };
  let body: BodyInit | undefined;
  if (init.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(init.json);
  } else if (init.form) {
    body = init.form;
  }
  const res = await fetch(`${metaApiBase()}/${path}`, { method: init.method, headers, body });
  const data = (await res.json().catch(() => ({}))) as GraphErrorBody & T;
  if (!res.ok || data.error) {
    const e = data.error ?? {};
    throw new MetaApiError(e.message || `Meta API error: ${res.status}`, {
      code: e.code ?? null,
      subcode: e.error_subcode ?? null,
      type: e.type ?? null,
      fbtraceId: e.fbtrace_id ?? null,
      httpStatus: res.status,
      details: e.error_data?.details ?? null,
      userTitle: e.error_user_title ?? null,
      userMessage: e.error_user_msg ?? null,
    });
  }
  return data;
}

export async function createFlow(args: {
  wabaId: string;
  accessToken: string;
  name: string;
  category: string;
  flowJson: Record<string, unknown>;
}): Promise<{ id: string; validationErrors: FlowValidationError[] }> {
  const data = await graph<{ id: string; validation_errors?: FlowValidationError[] }>(
    `${args.wabaId}/flows`,
    args.accessToken,
    {
      method: 'POST',
      json: { name: args.name, categories: [args.category], flow_json: JSON.stringify(args.flowJson) },
    },
  );
  return { id: data.id, validationErrors: data.validation_errors ?? [] };
}

export async function updateFlowJson(args: {
  flowId: string;
  accessToken: string;
  flowJson: Record<string, unknown>;
}): Promise<FlowValidationError[]> {
  const form = new FormData();
  form.append('name', 'flow.json');
  form.append('asset_type', 'FLOW_JSON');
  form.append(
    'file',
    new Blob([JSON.stringify(args.flowJson)], { type: 'application/json' }),
    'flow.json',
  );
  const data = await graph<{ validation_errors?: FlowValidationError[] }>(
    `${args.flowId}/assets`,
    args.accessToken,
    { method: 'POST', form },
  );
  return data.validation_errors ?? [];
}

export async function renameFlow(args: {
  flowId: string;
  accessToken: string;
  name: string;
  category: string;
}): Promise<void> {
  await graph(`${args.flowId}`, args.accessToken, {
    method: 'POST',
    json: { name: args.name, categories: [args.category] },
  });
}

export async function publishFlow(args: { flowId: string; accessToken: string }): Promise<void> {
  await graph(`${args.flowId}/publish`, args.accessToken, { method: 'POST' });
}

export async function deprecateFlow(args: { flowId: string; accessToken: string }): Promise<void> {
  await graph(`${args.flowId}/deprecate`, args.accessToken, { method: 'POST' });
}

export async function deleteFlow(args: { flowId: string; accessToken: string }): Promise<void> {
  await graph(`${args.flowId}`, args.accessToken, { method: 'DELETE' });
}

export async function getFlowStatus(args: { flowId: string; accessToken: string }): Promise<FlowStatus> {
  return graph<FlowStatus>(
    `${args.flowId}?fields=id,name,status,validation_errors`,
    args.accessToken,
    { method: 'GET' },
  );
}

/** One readable line per Meta validation error. */
export function describeValidationErrors(errors: FlowValidationError[]): string[] {
  return errors
    .map((e) => {
      const text = e.message || e.error || e.error_type || '';
      return e.line_start ? `${text} (line ${e.line_start})` : text;
    })
    .filter(Boolean)
    .slice(0, 10);
}

/** Plain-words reason for a failed Flows call. */
export function explainFlowError(err: unknown): string {
  if (err instanceof MetaApiError) {
    const text = [err.userTitle, err.userMessage, err.details].filter(Boolean).join(': ') || err.message;
    if (err.code === 10 || err.code === 200 || /permission/i.test(text)) {
      return `Meta refused: your WhatsApp access token lacks a permission WhatsApp Forms need (whatsapp_business_management and whatsapp_business_messaging). ${text}`;
    }
    if (/verif/i.test(text)) {
      return `Meta refused: WhatsApp Forms need a verified business (Meta Business Settings → Security Centre). ${text}`;
    }
    return `Meta refused: ${text}`;
  }
  return err instanceof Error ? err.message : 'Unknown error';
}

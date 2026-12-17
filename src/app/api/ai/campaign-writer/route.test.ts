import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireRole = vi.fn();
const accountHasFeature = vi.fn();
const loadAiConfig = vi.fn();
const generateReply = vi.fn();
const logAiUsage = vi.fn();

vi.mock('@/lib/auth/account', () => ({
  requireRole: (...a: unknown[]) => requireRole(...a),
  toErrorResponse: (err: unknown) => new Response(JSON.stringify({ error: String(err) }), { status: 500 }),
}));
vi.mock('@/lib/platform/features', () => ({ accountHasFeature: (...a: unknown[]) => accountHasFeature(...a) }));
vi.mock('@/lib/ai/config', () => ({ loadAiConfig: (...a: unknown[]) => loadAiConfig(...a) }));
vi.mock('@/lib/ai/generate', () => ({ generateReply: (...a: unknown[]) => generateReply(...a) }));
vi.mock('@/lib/ai/usage', () => ({ logAiUsage: (...a: unknown[]) => logAiUsage(...a) }));
vi.mock('@/lib/ai/admin-client', () => ({ supabaseAdmin: () => ({}) }));

import { POST } from './route';

const config = { provider: 'openai', model: 'gpt-x', apiKey: 'k', baseUrl: null };
let n = 0;
function call(body: unknown) {
  // A fresh account per call keeps the in-memory rate limiter out of the way.
  requireRole.mockResolvedValue({ supabase: {}, accountId: `acct-${++n}`, userId: 'u' });
  return POST(new Request('http://x/api/ai/campaign-writer', { method: 'POST', body: JSON.stringify(body) }));
}

const offer = { offer: 'Diwali sale: 30% off silk sarees', cta: 'quick_reply' };

describe('POST /api/ai/campaign-writer', () => {
  beforeEach(() => {
    accountHasFeature.mockResolvedValue(true);
    loadAiConfig.mockResolvedValue(config);
    generateReply.mockResolvedValue({
      text: JSON.stringify({
        drafts: [{ name: 'diwali', body: 'Hi {{1}}, 30% off silk sarees this Diwali!', samples: ['Asha'], buttons: ['Yes please'] }],
      }),
      usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
    });
  });

  it('needs admin', async () => {
    await call(offer);
    expect(requireRole).toHaveBeenCalledWith('admin');
  });

  it('is blocked without the ai plan feature', async () => {
    accountHasFeature.mockResolvedValue(false);
    const res = await call(offer);
    expect(res.status).toBe(403);
    expect(generateReply).not.toHaveBeenCalled();
  });

  it('rejects a bad brief before calling the AI', async () => {
    const res = await call({ offer: 'hi' });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('offerRequired');
    expect(generateReply).not.toHaveBeenCalled();
  });

  it('asks for an AI key when none is saved', async () => {
    loadAiConfig.mockResolvedValue(null);
    const res = await call(offer);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('ai_not_configured');
    expect(loadAiConfig.mock.calls[0][2]).toEqual({ requireActive: false });
  });

  it('returns valid drafts and logs usage', async () => {
    const res = await call(offer);
    expect(res.status).toBe(200);
    const { drafts } = await res.json();
    expect(drafts).toHaveLength(1);
    expect(drafts[0].buttons).toEqual([{ type: 'QUICK_REPLY', text: 'Yes please' }]);
    expect(generateReply.mock.calls[0][0].maxTokens).toBe(3000);
    expect(logAiUsage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ mode: 'draft', conversationId: null }));
  });

  it('reports unusable AI output', async () => {
    generateReply.mockResolvedValue({ text: 'no', usage: null });
    const res = await call(offer);
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe('no_drafts');
  });
});

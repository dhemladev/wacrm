import type { SupabaseClient } from '@supabase/supabase-js';

import {
  audienceFilterOf,
  isRetargetStatus,
  type AudienceConfig,
  type AudienceType,
  type CustomFieldOperator,
} from '@/lib/broadcast-audience';

/**
 * Saved audience segments (Telesure R2, migration 905). A segment is a
 * named broadcast audience — the same filters the broadcast wizard
 * uses — re-evaluated each time it's used.
 */
export interface ContactSegment {
  id: string;
  name: string;
  audience: AudienceConfig;
  created_at: string;
}

const SAVEABLE_TYPES: readonly AudienceType[] = ['all', 'tags', 'custom_field', 'broadcast'];
const OPERATORS: readonly CustomFieldOperator[] = ['is', 'is_not', 'contains'];
export const SEGMENT_NAME_MAX = 80;

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((v): v is string => typeof v === 'string' && v.length > 0);
  return list.length > 0 ? list : undefined;
}

/**
 * Whether an audience can be saved as a segment: a complete filter,
 * not a one-off CSV upload.
 */
export function isSaveableAudience(audience: AudienceConfig): boolean {
  switch (audience.type) {
    case 'all':
      return true;
    case 'tags':
      return (audience.tagIds?.length ?? 0) > 0;
    case 'custom_field':
      return Boolean(audience.customField?.fieldId && audience.customField.value);
    case 'broadcast':
      return Boolean(audience.broadcastId) && isRetargetStatus(audience.retargetStatus);
    default:
      return false;
  }
}

/**
 * Read a stored segment's audience back defensively: unknown types or
 * malformed fields give `null` rather than a half-built audience that
 * could resolve to everyone.
 */
export function parseSegmentAudience(raw: unknown): AudienceConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const type = r.type as AudienceType;
  if (!SAVEABLE_TYPES.includes(type)) return null;

  const audience: AudienceConfig = { type };
  const excludeTagIds = stringList(r.excludeTagIds);
  if (excludeTagIds) audience.excludeTagIds = excludeTagIds;
  if (typeof r.countryCode === 'string' && r.countryCode) audience.countryCode = r.countryCode;

  if (type === 'tags') audience.tagIds = stringList(r.tagIds);
  if (type === 'custom_field' && r.customField && typeof r.customField === 'object') {
    const cf = r.customField as Record<string, unknown>;
    if (
      typeof cf.fieldId === 'string' &&
      typeof cf.value === 'string' &&
      OPERATORS.includes(cf.operator as CustomFieldOperator)
    ) {
      audience.customField = {
        fieldId: cf.fieldId,
        operator: cf.operator as CustomFieldOperator,
        value: cf.value,
      };
    }
  }
  if (type === 'broadcast') {
    if (typeof r.broadcastId === 'string') audience.broadcastId = r.broadcastId;
    if (isRetargetStatus(r.retargetStatus)) audience.retargetStatus = r.retargetStatus;
  }
  return isSaveableAudience(audience) ? audience : null;
}

export function normaliseSegmentName(name: string): string | null {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (!trimmed || trimmed.length > SEGMENT_NAME_MAX) return null;
  return trimmed;
}

/**
 * Search, country-filter and sort a resolved segment the way the
 * contacts list does on the server: name / phone / email contains the
 * term, phone starts with the country pattern, newest first.
 */
export function filterContactsInMemory<
  C extends {
    name?: string | null;
    phone?: string | null;
    email?: string | null;
    phone_normalized?: string | null;
    created_at?: string | null;
  },
>(contacts: readonly C[], term: string, phonePattern: string | null): C[] {
  const needle = term.trim().toLowerCase();
  const digits = needle.replace(/\D/g, '');
  const prefix = phonePattern ? phonePattern.replace(/%$/, '') : null;
  return contacts
    .filter((c) => {
      if (prefix && !(c.phone_normalized ?? '').startsWith(prefix)) return false;
      if (!needle) return true;
      if ((c.name ?? '').toLowerCase().includes(needle)) return true;
      if ((c.email ?? '').toLowerCase().includes(needle)) return true;
      if (digits.length >= 3 && (c.phone ?? '').replace(/\D/g, '').includes(digits)) return true;
      return false;
    })
    .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
}

export async function listSegments(db: SupabaseClient): Promise<ContactSegment[]> {
  const { data, error } = await db
    .from('contact_segments')
    .select('id, name, audience, created_at')
    .order('name');
  if (error) throw new Error(error.message);
  const segments: ContactSegment[] = [];
  for (const row of data ?? []) {
    const audience = parseSegmentAudience(row.audience);
    if (audience) segments.push({ id: row.id, name: row.name, audience, created_at: row.created_at });
  }
  return segments;
}

export async function saveSegment(
  db: SupabaseClient,
  args: { accountId: string; userId: string | null; name: string; audience: AudienceConfig },
): Promise<ContactSegment> {
  const name = normaliseSegmentName(args.name);
  if (!name) throw new Error(`Give the segment a name (up to ${SEGMENT_NAME_MAX} characters).`);
  if (!isSaveableAudience(args.audience)) {
    throw new Error('Only complete filters can be saved as a segment (not CSV uploads).');
  }
  const audience = JSON.parse(JSON.stringify(audienceFilterOf(args.audience))) as AudienceConfig;
  const { data, error } = await db
    .from('contact_segments')
    .insert({ account_id: args.accountId, created_by: args.userId, name, audience })
    .select('id, name, audience, created_at')
    .single();
  if (error) {
    if (error.code === '23505') throw new Error('A segment with this name already exists.');
    throw new Error(error.message);
  }
  return { id: data.id, name: data.name, audience, created_at: data.created_at };
}

export async function deleteSegment(db: SupabaseClient, id: string): Promise<void> {
  const { error } = await db.from('contact_segments').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

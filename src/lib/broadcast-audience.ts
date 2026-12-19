import type { SupabaseClient } from '@supabase/supabase-js';

import {
  findPhoneCountry,
  phoneCountryLikePattern,
  phoneMatchesCountry,
} from '@/lib/contacts/phone-country';
import { fetchAllInChunks, fetchAllPages } from '@/lib/supabase/paged-query';
import type { Contact } from '@/types';

export type CustomFieldOperator = 'is' | 'is_not' | 'contains';

export interface CustomFieldFilter {
  fieldId: string;
  operator: CustomFieldOperator;
  value: string;
}

export type AudienceType = 'all' | 'tags' | 'custom_field' | 'csv' | 'broadcast';

/**
 * Retargeting: who to pick from an earlier broadcast, by how far each
 * recipient got. Statuses only move forward (sent → delivered → read →
 * replied), so `not_read` also covers people whose phone hides read
 * receipts.
 */
export type RetargetStatus =
  | 'all_received'
  | 'failed'
  | 'not_read'
  | 'read_not_replied'
  | 'replied'
  /** Click tracking (migration 906): opened a tracked link / didn't. */
  | 'clicked'
  | 'not_clicked';

export const RETARGET_STATUSES: readonly RetargetStatus[] = [
  'all_received',
  'not_read',
  'read_not_replied',
  'replied',
  'clicked',
  'not_clicked',
  'failed',
];

const RECEIVED = ['sent', 'delivered', 'read', 'replied'] as const;

const RETARGET_RECIPIENT_STATUSES: Record<RetargetStatus, readonly string[]> = {
  all_received: RECEIVED,
  failed: ['failed'],
  not_read: ['sent', 'delivered'],
  read_not_replied: ['read'],
  replied: ['replied'],
  clicked: RECEIVED,
  not_clicked: RECEIVED,
};

export function recipientStatusesFor(status: RetargetStatus): readonly string[] {
  return RETARGET_RECIPIENT_STATUSES[status] ?? [];
}

/** Whether a group also filters on the click: true / false / don't care. */
export function clickFilterFor(status: RetargetStatus): boolean | null {
  if (status === 'clicked') return true;
  if (status === 'not_clicked') return false;
  return null;
}

/** Does one recipient row belong to a retarget group? */
export function recipientInGroup(
  recipient: { status: string; clicked_at?: string | null },
  status: RetargetStatus,
): boolean {
  if (!recipientStatusesFor(status).includes(recipient.status)) return false;
  const click = clickFilterFor(status);
  if (click === null) return true;
  return click === Boolean(recipient.clicked_at);
}

export function isRetargetStatus(value: unknown): value is RetargetStatus {
  return typeof value === 'string' && Object.hasOwn(RETARGET_RECIPIENT_STATUSES, value);
}

export interface CsvAudienceRow {
  phone: string;
  name?: string;
}

export interface AudienceConfig {
  type: AudienceType;
  tagIds?: string[];
  customField?: CustomFieldFilter;
  csvContacts?: CsvAudienceRow[];
  excludeTagIds?: string[];
  countryCode?: string;
  /** `broadcast` audiences: the earlier broadcast to retarget. */
  broadcastId?: string;
  /** `broadcast` audiences: which of its recipients. */
  retargetStatus?: RetargetStatus;
}

/**
 * The audience fields saved with a broadcast (`audience_filter`) or a
 * saved segment. CSV rows are left out: they're a one-off upload.
 */
export function audienceFilterOf(audience: AudienceConfig): AudienceConfig {
  return {
    type: audience.type,
    tagIds: audience.tagIds,
    customField: audience.customField,
    excludeTagIds: audience.excludeTagIds,
    countryCode: audience.countryCode,
    broadcastId: audience.broadcastId,
    retargetStatus: audience.retargetStatus,
  };
}

async function withContext<T>(label: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to fetch ${label}: ${message}`);
  }
}

export function fetchTaggedContactIds(
  db: SupabaseClient,
  tagIds: readonly string[],
): Promise<Set<string>> {
  return withContext('contact tags', async () => {
    const rows = await fetchAllInChunks<{ contact_id: string }, string>(
      tagIds,
      (slice, from, to) =>
        db
          .from('contact_tags')
          .select('contact_id')
          .in('tag_id', slice)
          .order('id')
          .range(from, to),
    );
    return new Set(rows.map((row) => row.contact_id));
  });
}

export function fetchCustomFieldContactIds(
  db: SupabaseClient,
  filter: CustomFieldFilter,
): Promise<Set<string>> {
  return withContext('custom field matches', async () => {
    const { fieldId, operator, value } = filter;
    const rows = await fetchAllPages<{ contact_id: string }>((from, to) => {
      let query = db
        .from('contact_custom_values')
        .select('contact_id')
        .eq('custom_field_id', fieldId);
      if (operator === 'is') query = query.eq('value', value);
      else if (operator === 'is_not') query = query.neq('value', value);
      else query = query.ilike('value', `%${value}%`);
      return query.order('id').range(from, to);
    });
    return new Set(rows.map((row) => row.contact_id));
  });
}

export function fetchBroadcastContactIds(
  db: SupabaseClient,
  broadcastId: string,
  status: RetargetStatus,
): Promise<Set<string>> {
  return withContext('past broadcast recipients', async () => {
    const click = clickFilterFor(status);
    const rows = await fetchAllPages<{ contact_id: string | null }>((from, to) => {
      const query = db
        .from('broadcast_recipients')
        .select('contact_id')
        .eq('broadcast_id', broadcastId)
        .in('status', [...recipientStatusesFor(status)])
        .not('contact_id', 'is', null);
      // `.filter` keeps the builder's type shallow (a second `.not`
      // trips TS2589 "excessively deep").
      const filtered =
        click === null ? query : query.filter('clicked_at', click ? 'not.is' : 'is', null);
      return filtered.order('id').range(from, to);
    });
    const ids = new Set<string>();
    for (const row of rows) if (row.contact_id) ids.add(row.contact_id);
    return ids;
  });
}

export function fetchContactsByIds(
  db: SupabaseClient,
  ids: readonly string[],
): Promise<Contact[]> {
  return withContext('contacts', () =>
    fetchAllInChunks<Contact, string>(ids, (slice, from, to) =>
      db.from('contacts_safe').select('*').in('id', slice).order('id').range(from, to),
    ),
  );
}

export function fetchAllContacts(
  db: SupabaseClient,
  phonePattern: string | null = null,
): Promise<Contact[]> {
  return withContext('contacts', () =>
    fetchAllPages<Contact>((from, to) => {
      const query = db.from('contacts_safe').select('*');
      const filtered = phonePattern
        ? query.like('phone_normalized', phonePattern)
        : query;
      return filtered.order('id').range(from, to);
    }),
  );
}

export function fetchCountryContactIds(
  db: SupabaseClient,
  phonePattern: string,
): Promise<Set<string>> {
  return withContext('contacts by country', async () => {
    const rows = await fetchAllPages<{ id: string }>((from, to) =>
      db
        .from('contacts_safe')
        .select('id')
        .like('phone_normalized', phonePattern)
        .order('id')
        .range(from, to),
    );
    return new Set(rows.map((row) => row.id));
  });
}

function hasUnknownCountry(audience: AudienceConfig): boolean {
  return Boolean(audience.countryCode) && !findPhoneCountry(audience.countryCode);
}

function csvRowsInCountry(audience: AudienceConfig): CsvAudienceRow[] {
  const rows = audience.csvContacts ?? [];
  const { countryCode } = audience;
  if (!countryCode) return rows;
  return rows.filter((row) => phoneMatchesCountry(row.phone, countryCode));
}

async function fetchCountryFilter(
  db: SupabaseClient,
  audience: AudienceConfig,
): Promise<Set<string> | null> {
  const pattern = phoneCountryLikePattern(audience.countryCode);
  return pattern ? fetchCountryContactIds(db, pattern) : null;
}

async function fetchExcludedIds(
  db: SupabaseClient,
  audience: AudienceConfig,
): Promise<Set<string>> {
  if (!audience.excludeTagIds || audience.excludeTagIds.length === 0) {
    return new Set();
  }
  return fetchTaggedContactIds(db, audience.excludeTagIds);
}

function hasCustomFieldFilter(
  audience: AudienceConfig,
): audience is AudienceConfig & { customField: CustomFieldFilter } {
  return Boolean(audience.customField?.fieldId);
}

async function fetchAudienceContactIds(
  db: SupabaseClient,
  audience: AudienceConfig,
): Promise<Set<string> | null> {
  if (audience.type === 'tags' && audience.tagIds && audience.tagIds.length > 0) {
    return fetchTaggedContactIds(db, audience.tagIds);
  }
  if (audience.type === 'custom_field' && hasCustomFieldFilter(audience)) {
    return fetchCustomFieldContactIds(db, audience.customField);
  }
  if (
    audience.type === 'broadcast' &&
    audience.broadcastId &&
    isRetargetStatus(audience.retargetStatus)
  ) {
    return fetchBroadcastContactIds(db, audience.broadcastId, audience.retargetStatus);
  }
  return null;
}

export async function resolveAudienceContacts(
  db: SupabaseClient,
  audience: AudienceConfig,
  resolveCsv: (rows: CsvAudienceRow[]) => Promise<Contact[]>,
): Promise<Contact[]> {
  if (hasUnknownCountry(audience)) return [];
  const excluded = await fetchExcludedIds(db, audience);
  const keep = (contact: Contact) => !excluded.has(contact.id);

  if (audience.type === 'all') {
    const pattern = phoneCountryLikePattern(audience.countryCode);
    return (await fetchAllContacts(db, pattern)).filter(keep);
  }
  if (audience.type === 'csv') {
    const rows = csvRowsInCountry(audience);
    if (rows.length === 0) return [];
    return (await resolveCsv(rows)).filter(keep);
  }

  const ids = await fetchAudienceContactIds(db, audience);
  if (!ids) return [];
  const inCountry = await fetchCountryFilter(db, audience);
  const wanted = [...ids].filter(
    (id) => !excluded.has(id) && (!inCountry || inCountry.has(id)),
  );
  if (wanted.length === 0) return [];
  return fetchContactsByIds(db, wanted);
}

export async function countAudience(
  db: SupabaseClient,
  audience: AudienceConfig,
): Promise<number | null> {
  if (hasUnknownCountry(audience)) return 0;

  if (audience.type === 'csv') {
    return audience.csvContacts && audience.csvContacts.length > 0
      ? csvRowsInCountry(audience).length
      : null;
  }

  if (audience.type === 'all' && phoneCountryLikePattern(audience.countryCode)) {
    const inCountry = await fetchCountryFilter(db, audience);
    const excluded = await fetchExcludedIds(db, audience);
    let size = 0;
    for (const id of inCountry ?? []) if (!excluded.has(id)) size++;
    return size;
  }

  if (audience.type === 'all') {
    const { count, error } = await db
      .from('contacts')
      .select('id', { count: 'exact', head: true });
    if (error) throw new Error(`Failed to count contacts: ${error.message}`);
    const total = count ?? 0;
    const excluded = await fetchExcludedIds(db, audience);
    return Math.max(0, total - excluded.size);
  }

  if (audience.type === 'custom_field' && !audience.customField?.value) {
    return null;
  }

  const ids = await fetchAudienceContactIds(db, audience);
  if (!ids) return null;
  const excluded = await fetchExcludedIds(db, audience);
  const inCountry = await fetchCountryFilter(db, audience);
  let size = 0;
  for (const id of ids) {
    if (!excluded.has(id) && (!inCountry || inCountry.has(id))) size++;
  }
  return size;
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { KeySquare, Loader2, Plus, Trash2 } from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export const PERMISSIONS = [
  'chats_all',
  'contacts_export',
  'contacts_delete',
  'broadcasts_send',
  'automations_manage',
  'templates_manage',
  'reports_view',
  // Telesure R7: full customer numbers while "Hide customer numbers" is on.
  'contacts_phone_view',
] as const;
type Permission = (typeof PERMISSIONS)[number];

/** Same defaults as role_permission_default() in migration 916. */
export function defaultPermissions(base: 'agent' | 'viewer'): Record<Permission, boolean> {
  const agent = base === 'agent';
  return {
    chats_all: true,
    contacts_export: agent,
    contacts_delete: agent,
    broadcasts_send: agent,
    automations_manage: agent,
    templates_manage: false,
    reports_view: false,
    contacts_phone_view: false,
  };
}

interface Role {
  id: string;
  name: string;
  base_role: 'agent' | 'viewer';
  permissions: Partial<Record<Permission, boolean>>;
}

interface MemberRow {
  user_id: string;
  full_name: string | null;
  email: string | null;
  account_role: string;
  custom_role_id: string | null;
}

/** Telesure R5: named roles with permission switches, and who has them. */
export function CustomRolesCard() {
  const t = useTranslations('Settings.customRoles');
  const { accountId, canManageMembers } = useAuth();
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [draft, setDraft] = useState<Role | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!accountId) return;
    const supabase = createClient();
    const [{ data: r }, { data: m }] = await Promise.all([
      supabase.from('account_roles').select('id, name, base_role, permissions').eq('account_id', accountId).order('name'),
      supabase
        .from('profiles')
        .select('user_id, full_name, email, account_role, custom_role_id')
        .eq('account_id', accountId)
        .in('account_role', ['agent', 'viewer']),
    ]);
    setRoles((r as Role[] | null) ?? []);
    setMembers((m as MemberRow[] | null) ?? []);
  }, [accountId]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      if (alive) await load();
    })();
    return () => {
      alive = false;
    };
  }, [load]);

  if (!canManageMembers) return null;

  async function saveRole() {
    if (!draft || !accountId) return;
    if (!draft.name.trim()) {
      toast.error(t('nameRequired'));
      return;
    }
    setBusy(true);
    const supabase = createClient();
    const row = {
      account_id: accountId,
      name: draft.name.trim().slice(0, 60),
      base_role: draft.base_role,
      permissions: { ...defaultPermissions(draft.base_role), ...draft.permissions },
      updated_at: new Date().toISOString(),
    };
    const { error } = draft.id
      ? await supabase.from('account_roles').update(row).eq('id', draft.id)
      : await supabase.from('account_roles').insert(row);
    setBusy(false);
    if (error) {
      toast.error(error.code === '23505' ? t('nameTaken') : t('saveFailed'));
      return;
    }
    setDraft(null);
    toast.success(t('saved'));
    await load();
  }

  async function deleteRole(role: Role) {
    if (!window.confirm(t('confirmDelete', { name: role.name }))) return;
    const { error } = await createClient().from('account_roles').delete().eq('id', role.id);
    if (error) toast.error(t('saveFailed'));
    else await load();
  }

  async function assign(member: MemberRow, roleId: string) {
    const { error } = await createClient().rpc('set_member_custom_role', {
      p_user_id: member.user_id,
      p_role_id: roleId || null,
    });
    if (error) toast.error(error.message);
    else {
      toast.success(t('assigned'));
      await load();
    }
  }

  const perms = draft ? { ...defaultPermissions(draft.base_role), ...draft.permissions } : null;

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <KeySquare className="size-4 text-primary" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {roles === null ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : (
          <>
            {roles.length === 0 && !draft && <p className="text-muted-foreground">{t('none')}</p>}
            <ul className="divide-y divide-border">
              {roles.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2 py-2">
                  <button type="button" className="text-left" onClick={() => setDraft(r)}>
                    <span className="text-foreground">{r.name}</span>{' '}
                    <span className="text-xs text-muted-foreground">({t(`base.${r.base_role}`)})</span>
                  </button>
                  <Button size="icon" variant="ghost" onClick={() => void deleteRole(r)} aria-label={t('delete')}>
                    <Trash2 className="size-3.5" />
                  </Button>
                </li>
              ))}
            </ul>

            {draft && perms ? (
              <div className="space-y-3 rounded-md border border-border p-3">
                <div className="flex flex-wrap gap-2">
                  <Input
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    placeholder={t('namePlaceholder')}
                    className="max-w-xs"
                  />
                  <select
                    value={draft.base_role}
                    onChange={(e) => setDraft({ ...draft, base_role: e.target.value as 'agent' | 'viewer', permissions: {} })}
                    className="h-9 rounded-md border border-input bg-background px-2"
                    aria-label={t('baseLabel')}
                  >
                    <option value="agent">{t('base.agent')}</option>
                    <option value="viewer">{t('base.viewer')}</option>
                  </select>
                </div>
                {PERMISSIONS.map((p) => (
                  <label key={p} className="flex items-center justify-between gap-3">
                    <span>
                      <span className="block text-foreground">{t(`perms.${p}.label`)}</span>
                      <span className="block text-xs text-muted-foreground">{t(`perms.${p}.hint`)}</span>
                    </span>
                    <Switch
                      checked={perms[p]}
                      disabled={draft.base_role === 'viewer' && p !== 'chats_all' && p !== 'reports_view' && p !== 'contacts_phone_view'}
                      onCheckedChange={(v) => setDraft({ ...draft, permissions: { ...draft.permissions, [p]: v } })}
                    />
                  </label>
                ))}
                {draft.base_role === 'viewer' && <p className="text-xs text-muted-foreground">{t('viewerHint')}</p>}
                <div className="flex gap-2">
                  <Button onClick={() => void saveRole()} disabled={busy}>
                    {busy && <Loader2 className="size-4 animate-spin" />}
                    {t('save')}
                  </Button>
                  <Button variant="ghost" onClick={() => setDraft(null)}>
                    {t('cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setDraft({ id: '', name: '', base_role: 'agent', permissions: {} })}
              >
                <Plus className="size-4" />
                {t('add')}
              </Button>
            )}

            {roles.length > 0 && members.length > 0 && (
              <div className="space-y-2 border-t border-border pt-3">
                <p className="text-muted-foreground">{t('assignTitle')}</p>
                {members.map((m) => (
                  <div key={m.user_id} className="flex items-center justify-between gap-3">
                    <span className="truncate text-foreground">{m.full_name || m.email}</span>
                    <select
                      value={m.custom_role_id ?? ''}
                      onChange={(e) => void assign(m, e.target.value)}
                      className="h-8 rounded-md border border-input bg-background px-2"
                      aria-label={t('assignLabel')}
                    >
                      <option value="">{t('standard', { role: m.account_role })}</option>
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

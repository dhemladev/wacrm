import { StaffManager } from '@/components/admin/staff-manager';
import { getPlatformAdmin } from '@/lib/platform/admin-auth';
import { listStaff } from '@/lib/platform/admin-data';

export default async function AdminStaffPage() {
  const [staff, me] = await Promise.all([listStaff(), getPlatformAdmin()]);
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <h1 className="text-xl font-semibold text-foreground">Staff</h1>
        <p className="text-sm text-muted-foreground">
          Telesure staff who can open this admin panel. A new staff member must sign in to WACRM once before you add them.
        </p>
      </div>
      <StaffManager staff={staff} currentUserId={me?.userId ?? ''} />
    </div>
  );
}

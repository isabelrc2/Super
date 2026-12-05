import GroupsDashboard from '@/components/GroupsDashboard';
import { createSupabaseServerClient, requireUser } from '@/lib/auth';
import {
  listUserCustomCategories,
  listUserExclusions,
  resolveUserPostalCode,
} from '@/lib/custom-categories-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

type PageSearchParams = Promise<{
  cp?: string | string[];
}>;

function pickFirst(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function GroupsPage({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  if (!isSupabaseConfigured()) {
    return (
      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
          Configura{' '}
          <code className="font-mono text-xs">NEXT_PUBLIC_SUPABASE_URL</code> y{' '}
          <code className="font-mono text-xs">
            NEXT_PUBLIC_SUPABASE_ANON_KEY
          </code>{' '}
          para gestionar tus grupos de sustitutos.
        </div>
      </main>
    );
  }

  const user = await requireUser('/grupos');
  const resolved = await searchParams;
  const supabase = await createSupabaseServerClient();
  const postalCode = await resolveUserPostalCode(
    user.id,
    pickFirst(resolved.cp),
    { supabase },
  );

  const [groups, exclusions] = await Promise.all([
    listUserCustomCategories(user.id, { postalCode }, { supabase }),
    listUserExclusions(user.id, { supabase }),
  ]);

  return (
    <main className="min-h-screen">
      <GroupsDashboard
        initialGroups={groups}
        initialExclusions={exclusions}
        postalCode={postalCode}
      />
    </main>
  );
}

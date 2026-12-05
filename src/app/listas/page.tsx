import ShoppingListsDashboard from '@/components/ShoppingListsDashboard';
import { createSupabaseServerClient, requireUser } from '@/lib/auth';
import {
  listUserShoppingLists,
  resolveUserPostalCode,
} from '@/lib/shopping-lists-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

type PageSearchParams = Promise<{
  cp?: string | string[];
}>;

function pickFirst(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ShoppingListsPage({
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
          para gestionar tus listas de compra.
        </div>
      </main>
    );
  }

  const user = await requireUser('/listas');
  const resolved = await searchParams;
  const supabase = await createSupabaseServerClient();
  const postalCode = await resolveUserPostalCode(
    user.id,
    pickFirst(resolved.cp),
    { supabase },
  );

  const overview = await listUserShoppingLists(
    user.id,
    { postalCode, includeArchived: false },
    { supabase },
  );

  return (
    <main className="min-h-screen">
      <ShoppingListsDashboard initialOverview={overview} />
    </main>
  );
}

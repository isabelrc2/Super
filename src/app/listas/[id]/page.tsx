import { notFound } from 'next/navigation';
import ShoppingListView, {
  type ShoppingListViewMode,
} from '@/components/ShoppingListView';
import { createSupabaseServerClient, requireUser } from '@/lib/auth';
import {
  fetchShoppingListDetail,
  isValidUuid,
  resolveUserPostalCode,
} from '@/lib/shopping-lists-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

type PageParams = Promise<{ id: string }>;
type PageSearchParams = Promise<{
  cp?: string | string[];
  modo?: string | string[];
}>;

function pickFirst(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ShoppingListDetailPage({
  params,
  searchParams,
}: {
  params: PageParams;
  searchParams: PageSearchParams;
}) {
  const { id } = await params;

  if (!isSupabaseConfigured()) {
    return (
      <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
          Configura{' '}
          <code className="font-mono text-xs">NEXT_PUBLIC_SUPABASE_URL</code> y{' '}
          <code className="font-mono text-xs">
            NEXT_PUBLIC_SUPABASE_ANON_KEY
          </code>{' '}
          para ver tus listas de compra.
        </div>
      </main>
    );
  }

  const user = await requireUser(`/listas/${id}`);
  if (!isValidUuid(id)) {
    notFound();
  }

  const resolvedSearch = await searchParams;
  const supabase = await createSupabaseServerClient();
  const postalCode = await resolveUserPostalCode(
    user.id,
    pickFirst(resolvedSearch.cp),
    { supabase },
  );

  const detail = await fetchShoppingListDetail(
    {
      userId: user.id,
      listId: id,
      postalCode,
      currentUserEmail: user.email ?? null,
    },
    { supabase },
  );

  if (!detail) {
    notFound();
  }

  const rawMode = pickFirst(resolvedSearch.modo)?.toLowerCase();
  const initialViewMode: ShoppingListViewMode =
    rawMode === 'supermercado' ? 'supermarket' : 'planning';

  return (
    <main className="min-h-screen">
      <ShoppingListView
        initialDetail={detail}
        initialViewMode={initialViewMode}
      />
    </main>
  );
}

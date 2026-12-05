import { notFound } from 'next/navigation';
import BasketOptimizerPanel from '@/components/BasketOptimizerPanel';
import { createSupabaseServerClient, requireUser } from '@/lib/auth';
import {
  fetchListOptimizationData,
  isValidUuid,
  resolveUserPostalCode,
} from '@/lib/basket-optimizer';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

type PageParams = Promise<{ id: string }>;
type PageSearchParams = Promise<{
  cp?: string | string[];
}>;

function pickFirst(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function OptimizeShoppingListPage({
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
          para optimizar tu cesta de la compra.
        </div>
      </main>
    );
  }

  const user = await requireUser(`/listas/${id}/optimizar`);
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

  const initialData = await fetchListOptimizationData(
    {
      userId: user.id,
      listId: id,
      postalCode,
      currentUserEmail: user.email ?? null,
    },
    { supabase },
  );

  if (!initialData) {
    notFound();
  }

  return (
    <main className="min-h-screen">
      <BasketOptimizerPanel initialData={initialData} />
    </main>
  );
}

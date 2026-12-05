import { notFound } from 'next/navigation';
import GroupDetailView from '@/components/GroupDetailView';
import { createSupabaseServerClient, requireUser } from '@/lib/auth';
import {
  fetchCustomCategoryDetail,
  isValidUuid,
  resolveUserPostalCode,
} from '@/lib/custom-categories-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

type PageParams = Promise<{ id: string }>;
type PageSearchParams = Promise<{ cp?: string | string[] }>;

function pickFirst(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function GroupDetailPage({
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
          para ver tus grupos de sustitutos.
        </div>
      </main>
    );
  }

  const user = await requireUser(`/grupos/${id}`);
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

  const detail = await fetchCustomCategoryDetail(
    { userId: user.id, categoryId: id, postalCode },
    { supabase },
  );

  if (!detail) {
    notFound();
  }

  return (
    <main className="min-h-screen">
      <GroupDetailView initialDetail={detail} />
    </main>
  );
}

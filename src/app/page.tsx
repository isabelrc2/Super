import PriceComparator from '@/components/PriceComparator';
import {
  DEFAULT_POSTAL_CODE,
  executeProductSearch,
  isValidPostalCode,
  type SearchResponse,
} from '@/lib/search-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

type PageSearchParams = Promise<{
  q?: string | string[];
  cp?: string | string[];
}>;

const DEFAULT_INITIAL_QUERY = 'aceite oliva';

function pickFirst(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function HomePage({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  const resolved = await searchParams;
  const rawCp = pickFirst(resolved.cp)?.trim();
  const postalCode =
    rawCp && isValidPostalCode(rawCp) ? rawCp : DEFAULT_POSTAL_CODE;

  const hasExplicitQuery = resolved.q !== undefined;
  const query = hasExplicitQuery
    ? (pickFirst(resolved.q) ?? '').trim()
    : DEFAULT_INITIAL_QUERY;

  const supabaseConfigured = isSupabaseConfigured();
  let initialError: string | null = null;

  let initialData: SearchResponse = {
    postalCode,
    query,
    normalizedQuery: query,
    searchMode: query ? 'text' : 'empty',
    totalResults: 0,
    totalGroups: 0,
    multiSupermarketGroups: 0,
    freshness: [
      {
        slug: 'mercadona',
        name: 'Mercadona',
        dataSource: 'direct_internal_api',
        postalCode,
        hasZone: false,
        lastRecordedAt: null,
      },
      {
        slug: 'dia',
        name: 'Dia',
        dataSource: 'direct_internal_api',
        postalCode,
        hasZone: false,
        lastRecordedAt: null,
      },
      {
        slug: 'consum',
        name: 'Consum',
        dataSource: 'direct_internal_api',
        postalCode,
        hasZone: false,
        lastRecordedAt: null,
      },
      {
        slug: 'carrefour',
        name: 'Carrefour',
        dataSource: 'third_party_aggregator',
        postalCode,
        hasZone: false,
        lastRecordedAt: null,
      },
    ],
    groups: [],
    results: [],
  };

  if (supabaseConfigured) {
    try {
      initialData = await executeProductSearch({ query, postalCode });
    } catch (error: unknown) {
      initialError =
        error instanceof Error
          ? error.message
          : 'No se pudo cargar la consulta inicial desde Supabase.';
    }
  }

  return (
    <main className="min-h-screen">
      <PriceComparator
        initialData={initialData}
        supabaseConfigured={supabaseConfigured}
        initialError={initialError}
      />
    </main>
  );
}

import OffersRadar from '@/components/OffersRadar';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import { DEFAULT_POSTAL_CODE, isValidPostalCode } from '@/lib/search-service';
import { isSupabaseConfigured } from '@/lib/supabase';
import {
  fetchOffersRadarData,
  type OffersPageData,
} from '@/lib/trends-service';

export const dynamic = 'force-dynamic';

type PageSearchParams = Promise<{
  cp?: string | string[];
}>;

function pickFirst(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function OffersPage({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  const resolved = await searchParams;
  const rawCp = pickFirst(resolved.cp)?.trim();
  const postalCode =
    rawCp && isValidPostalCode(rawCp) ? rawCp : DEFAULT_POSTAL_CODE;

  const supabaseConfigured = isSupabaseConfigured();
  const user = await getOptionalUser();

  let initialError: string | null = null;
  let initialData: OffersPageData = {
    postalCode,
    isAuthenticated: Boolean(user),
    marketDrops: [],
    shrinkflationAlerts: [],
    personalDrops: [],
    stockpileAlerts: [],
    crossStoreHighlights: [],
    stats: {
      dropsCount: 0,
      shrinkflationCount: 0,
      personalTrackedCount: 0,
      stockpileCount: 0,
      nonPerishableGroupsCount: 0,
      crossStoreHighlightsCount: 0,
    },
  };

  if (supabaseConfigured) {
    try {
      const supabase = user ? await createSupabaseServerClient() : undefined;
      initialData = await fetchOffersRadarData(
        { postalCode, userId: user?.id ?? null },
        supabase ? { supabase } : {},
      );
    } catch (error: unknown) {
      initialError =
        error instanceof Error
          ? error.message
          : 'No se pudo cargar el radar de precios desde Supabase.';
    }
  }

  return (
    <main className="min-h-screen">
      <OffersRadar
        initialData={initialData}
        supabaseConfigured={supabaseConfigured}
        initialError={initialError}
      />
    </main>
  );
}

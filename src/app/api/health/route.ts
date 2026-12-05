import { NextResponse } from 'next/server';
import {
  DEFAULT_POSTAL_CODE,
  fetchSupermarketFreshness,
  isValidPostalCode,
} from '@/lib/search-service';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const postalCode = (searchParams.get('cp') ?? DEFAULT_POSTAL_CODE).trim();

  if (!isValidPostalCode(postalCode)) {
    return NextResponse.json(
      {
        error: `Código postal inválido: "${postalCode}". Debe contener exactamente 5 dígitos.`,
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      {
        status: 'degraded',
        error:
          'Supabase no está configurado en el servidor (faltan NEXT_PUBLIC_SUPABASE_URL y NEXT_PUBLIC_SUPABASE_ANON_KEY).',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const supabase = getSupabaseClient();
    const { freshness } = await fetchSupermarketFreshness(supabase, postalCode);

    const directMarkets = freshness.filter(
      (f) => f.dataSource === 'direct_internal_api',
    );
    const hasAnyOkDirect = directMarkets.some((f) => Boolean(f.lastSyncRunAt));
    const hasRecentError = directMarkets.some(
      (f) => f.lastSyncStatus === 'error',
    );

    return NextResponse.json(
      {
        status: hasAnyOkDirect && !hasRecentError ? 'ok' : 'degraded',
        postalCode,
        checkedAt: new Date().toISOString(),
        supermarkets: freshness,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { status: 'error', error: `Error consultando salud de ingesta: ${message}` },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

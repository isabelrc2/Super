import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import { DEFAULT_POSTAL_CODE, isValidPostalCode } from '@/lib/search-service';
import { isSupabaseConfigured } from '@/lib/supabase';
import { fetchOffersRadarData } from '@/lib/trends-service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const postalCode = (searchParams.get('cp') ?? DEFAULT_POSTAL_CODE).trim();

  if (!isValidPostalCode(postalCode)) {
    return NextResponse.json(
      {
        error:
          'Código postal inválido. Introduce exactamente 5 dígitos numéricos (ej. 28010).',
      },
      {
        status: 400,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      {
        error:
          'Supabase no está configurado en el servidor. Revisa NEXT_PUBLIC_SUPABASE_URL y NEXT_PUBLIC_SUPABASE_ANON_KEY.',
      },
      {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  }

  try {
    const user = await getOptionalUser();
    const supabase = user ? await createSupabaseServerClient() : undefined;
    const data = await fetchOffersRadarData(
      { postalCode, userId: user?.id ?? null },
      supabase ? { supabase } : {},
    );

    return NextResponse.json(data, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error: unknown) {
    const message =
      error instanceof Error
        ? error.message
        : 'Error inesperado consultando tendencias de precios.';
    return NextResponse.json(
      { error: message },
      {
        status: 500,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  }
}

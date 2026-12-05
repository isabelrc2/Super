import { NextResponse } from 'next/server';
import {
  DEFAULT_POSTAL_CODE,
  executeProductSearch,
  isValidPostalCode,
} from '@/lib/search-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const query = searchParams.get('q') ?? '';
  const postalCode = (searchParams.get('cp') ?? DEFAULT_POSTAL_CODE).trim();
  const diet = searchParams.getAll('diet');
  const excludeAllergens = searchParams.getAll('excludeAllergens');
  const maxNutriscore =
    searchParams.get('maxNutriscore') ?? searchParams.get('nutriscore');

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
        error:
          'Supabase no está configurado en el servidor (faltan NEXT_PUBLIC_SUPABASE_URL y NEXT_PUBLIC_SUPABASE_ANON_KEY).',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const payload = await executeProductSearch({
      query,
      postalCode,
      diet,
      excludeAllergens,
      maxNutriscore,
    });
    return NextResponse.json(payload, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { error: `Error ejecutando búsqueda: ${message}` },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}

import { NextResponse } from 'next/server';
import {
  EanScannerServiceError,
  isValidEanCode,
  lookupProductByEan,
} from '@/lib/ean-scanner-service';
import { DEFAULT_POSTAL_CODE, isValidPostalCode } from '@/lib/search-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

type RouteContext = {
  params: Promise<{ ean: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const { ean } = await context.params;
  const { searchParams } = new URL(request.url);
  const postalCode = (searchParams.get('cp') ?? DEFAULT_POSTAL_CODE).trim();

  if (!isValidEanCode(ean)) {
    return NextResponse.json(
      {
        error:
          'Código EAN inválido. Introduce entre 8 y 14 dígitos numéricos (ej. 8411090617306).',
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (!isValidPostalCode(postalCode)) {
    return NextResponse.json(
      {
        error:
          'Código postal inválido. Introduce exactamente 5 dígitos numéricos (ej. 28010).',
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      {
        error:
          'Supabase no está configurado en el servidor. Revisa NEXT_PUBLIC_SUPABASE_URL y NEXT_PUBLIC_SUPABASE_ANON_KEY.',
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const result = await lookupProductByEan({ ean, postalCode });

    if (!result.found) {
      return NextResponse.json(
        {
          ...result,
          error:
            'No se encontró ningún producto con este EAN en el catálogo actual.',
        },
        { status: 404, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(result, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error: unknown) {
    if (error instanceof EanScannerServiceError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.statusCode, headers: NO_STORE_HEADERS },
      );
    }
    const message =
      error instanceof Error
        ? error.message
        : 'Error inesperado consultando el código de barras EAN.';
    return NextResponse.json(
      { error: message },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

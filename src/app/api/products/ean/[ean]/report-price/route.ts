import { NextResponse } from 'next/server';
import { getOptionalUser } from '@/lib/auth';
import {
  EanScannerServiceError,
  isValidEanCode,
  reportAislePriceForEan,
} from '@/lib/ean-scanner-service';
import { DEFAULT_POSTAL_CODE } from '@/lib/search-service';
import {
  isSupabaseAdminConfigured,
  isSupabaseConfigured,
} from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

type RouteContext = {
  params: Promise<{ ean: string }>;
};

type ReportPriceRequestBody = {
  supermarketSlug?: string;
  postalCode?: string;
  price?: number | string;
  loyaltyPrice?: number | string | null;
  productName?: string | null;
  confirmOutlier?: boolean;
};

export async function POST(request: Request, context: RouteContext) {
  if (!isSupabaseConfigured() || !isSupabaseAdminConfigured()) {
    return NextResponse.json(
      { error: 'Supabase no está configurado completamente en el servidor.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const { ean } = await context.params;
  if (!isValidEanCode(ean)) {
    return NextResponse.json(
      {
        error:
          'Código EAN inválido. Introduce entre 8 y 14 dígitos numéricos (ej. 8411090617306).',
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const user = await getOptionalUser();
  if (!user) {
    return NextResponse.json(
      {
        error: 'Inicia sesión para registrar un precio visto en tienda.',
        loginUrl: `/login?next=${encodeURIComponent(`/escaner?ean=${ean}`)}`,
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  let body: ReportPriceRequestBody;
  try {
    body = (await request.json()) as ReportPriceRequestBody;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const result = await reportAislePriceForEan({
      ean,
      supermarketSlug: body.supermarketSlug ?? '',
      postalCode: body.postalCode ?? DEFAULT_POSTAL_CODE,
      price: body.price ?? '',
      loyaltyPrice: body.loyaltyPrice ?? null,
      productName: body.productName ?? null,
      confirmOutlier: Boolean(body.confirmOutlier),
    });

    return NextResponse.json(result, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error: unknown) {
    if (error instanceof EanScannerServiceError) {
      return NextResponse.json(
        {
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
          ...(error.details ? { details: error.details } : {}),
        },
        { status: error.statusCode, headers: NO_STORE_HEADERS },
      );
    }

    const message =
      error instanceof Error
        ? error.message
        : 'Error inesperado registrando el precio visto en tienda.';
    return NextResponse.json(
      { error: message },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

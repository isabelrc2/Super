import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import {
  CustomCategoryServiceError,
  removeProductWatchlist,
  upsertProductWatchlist,
} from '@/lib/custom-categories-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

function mapErrorResponse(error: unknown, fallbackMessage: string) {
  if (error instanceof CustomCategoryServiceError) {
    return NextResponse.json(
      { error: error.message },
      { status: error.statusCode, headers: NO_STORE_HEADERS },
    );
  }
  const message = error instanceof Error ? error.message : fallbackMessage;
  return NextResponse.json(
    { error: message },
    { status: 500, headers: NO_STORE_HEADERS },
  );
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase no está configurado en el servidor.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const user = await getOptionalUser();
  if (!user) {
    return NextResponse.json(
      {
        error: 'Inicia sesión para seguir precios de productos.',
        loginUrl: '/login?next=/',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  let body: {
    productId?: string;
    targetUnitPrice?: number | string | null;
    minDropPercent?: number | string | null;
  };
  try {
    body = (await request.json()) as {
      productId?: string;
      targetUnitPrice?: number | string | null;
      minDropPercent?: number | string | null;
    };
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const watchlist = await upsertProductWatchlist(
      user.id,
      {
        productId: body.productId ?? '',
        targetUnitPrice: body.targetUnitPrice,
        minDropPercent: body.minDropPercent,
      },
      { supabase },
    );
    return NextResponse.json(
      { watchlist },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error activando el seguimiento de precio.');
  }
}

export async function DELETE(request: Request) {
  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase no está configurado en el servidor.' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const user = await getOptionalUser();
  if (!user) {
    return NextResponse.json(
      {
        error: 'Inicia sesión para gestionar tus alertas de precio.',
        loginUrl: '/login?next=/',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { searchParams } = new URL(request.url);
  const productId = searchParams.get('productId') ?? '';

  try {
    const supabase = await createSupabaseServerClient();
    await removeProductWatchlist(user.id, productId, { supabase });
    return NextResponse.json(
      { removed: true },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error eliminando el seguimiento de precio.');
  }
}

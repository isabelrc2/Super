import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import {
  CustomCategoryServiceError,
  excludeProduct,
  listUserExclusions,
  restoreExcludedProduct,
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

export async function GET() {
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
        error: 'Inicia sesión para ver tus productos descartados.',
        loginUrl: '/login?next=/grupos',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const exclusions = await listUserExclusions(user.id, { supabase });
    return NextResponse.json(
      { exclusions },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error consultando exclusiones.');
  }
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
        error: 'Inicia sesión para descartar productos.',
        loginUrl: '/login?next=/',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  let body: { productId?: string; reason?: string | null };
  try {
    body = (await request.json()) as {
      productId?: string;
      reason?: string | null;
    };
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const exclusion = await excludeProduct(
      user.id,
      { productId: body.productId ?? '', reason: body.reason },
      { supabase },
    );
    return NextResponse.json(
      { exclusion },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error descartando el producto.');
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
        error: 'Inicia sesión para restaurar productos descartados.',
        loginUrl: '/login?next=/',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { searchParams } = new URL(request.url);
  const productId = searchParams.get('productId') ?? '';

  try {
    const supabase = await createSupabaseServerClient();
    await restoreExcludedProduct(user.id, productId, { supabase });
    return NextResponse.json(
      { restored: true },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error restaurando el producto.');
  }
}

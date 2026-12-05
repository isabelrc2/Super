import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import {
  CustomCategoryServiceError,
  removeCategoryItem,
  updateCategoryItem,
  upsertCategoryItem,
  type CategoryItemInput,
} from '@/lib/custom-categories-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

type RouteContext = {
  params: Promise<{ id: string }>;
};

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

export async function POST(request: Request, context: RouteContext) {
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
        error: 'Inicia sesión para añadir productos a tus grupos.',
        loginUrl: '/login?next=/',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  let body: CategoryItemInput & { productId?: string };
  try {
    body = (await request.json()) as CategoryItemInput & { productId?: string };
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const item = await upsertCategoryItem(
      user.id,
      id,
      {
        productId: body.productId ?? '',
        qualityTier: body.qualityTier,
        maxAcceptableUnitPrice: body.maxAcceptableUnitPrice,
        notes: body.notes,
      },
      { supabase },
    );

    return NextResponse.json(
      { item },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error añadiendo el producto al grupo.');
  }
}

export async function PATCH(request: Request, context: RouteContext) {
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
        error: 'Inicia sesión para actualizar productos del grupo.',
        loginUrl: '/login?next=/grupos',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  let body: CategoryItemInput & { itemId?: string };
  try {
    body = (await request.json()) as CategoryItemInput & { itemId?: string };
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const item = await updateCategoryItem(user.id, id, body.itemId ?? '', body, {
      supabase,
    });
    return NextResponse.json(
      { item },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error actualizando el producto del grupo.');
  }
}

export async function DELETE(request: Request, context: RouteContext) {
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
        error: 'Inicia sesión para quitar productos del grupo.',
        loginUrl: '/login?next=/grupos',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  const { searchParams } = new URL(request.url);
  const itemId = searchParams.get('itemId') ?? undefined;
  const productId = searchParams.get('productId') ?? undefined;

  try {
    const supabase = await createSupabaseServerClient();
    await removeCategoryItem(user.id, id, { itemId, productId }, { supabase });
    return NextResponse.json(
      { removed: true },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error quitando el producto del grupo.');
  }
}

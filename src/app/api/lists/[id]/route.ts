import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import { DEFAULT_POSTAL_CODE, isValidPostalCode } from '@/lib/search-service';
import {
  deleteShoppingList,
  fetchShoppingListDetail,
  isValidUuid,
  ShoppingListServiceError,
  updateShoppingList,
  type ShoppingListInput,
} from '@/lib/shopping-lists-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

type RouteContext = {
  params: Promise<{ id: string }>;
};

function mapErrorResponse(error: unknown, fallbackMessage: string) {
  if (error instanceof ShoppingListServiceError) {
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

export async function GET(request: Request, context: RouteContext) {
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
        error: 'Inicia sesión para consultar esta lista de compra.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  if (!isValidUuid(id)) {
    return NextResponse.json(
      { error: 'Identificador de lista inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const { searchParams } = new URL(request.url);
  const rawCp = (searchParams.get('cp') ?? DEFAULT_POSTAL_CODE).trim();
  if (!isValidPostalCode(rawCp)) {
    return NextResponse.json(
      {
        error:
          'Código postal inválido. Introduce exactamente 5 dígitos numéricos (ej. 28010).',
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const detail = await fetchShoppingListDetail(
      {
        userId: user.id,
        listId: id,
        postalCode: rawCp,
        currentUserEmail: user.email ?? null,
      },
      { supabase },
    );

    if (!detail) {
      return NextResponse.json(
        { error: 'Lista de compra no encontrada.' },
        { status: 404, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(detail, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error consultando el detalle de la lista.');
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
        error: 'Inicia sesión para modificar esta lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  let body: Partial<ShoppingListInput>;
  try {
    body = (await request.json()) as Partial<ShoppingListInput>;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const list = await updateShoppingList(user.id, id, body, { supabase });
    return NextResponse.json(
      { list },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error actualizando la lista.');
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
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
        error: 'Inicia sesión para eliminar esta lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  try {
    const supabase = await createSupabaseServerClient();
    await deleteShoppingList(user.id, id, { supabase });
    return NextResponse.json(
      { deleted: true },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error eliminando la lista.');
  }
}

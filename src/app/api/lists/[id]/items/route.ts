import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import {
  createShoppingListItem,
  deleteShoppingListItem,
  resetCheckedShoppingListItems,
  ShoppingListServiceError,
  updateShoppingListItem,
  type ListItemInput,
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
        error: 'Inicia sesión para añadir ítems a esta lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  let body: ListItemInput;
  try {
    body = (await request.json()) as ListItemInput;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const item = await createShoppingListItem(user.id, id, body, { supabase });

    return NextResponse.json(
      { item },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error añadiendo el ítem a la lista.');
  }
}

type PatchItemPayload = Partial<ListItemInput> & {
  itemId?: string;
  resetChecked?: boolean;
};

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
        error: 'Inicia sesión para modificar ítems de esta lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  let body: PatchItemPayload;
  try {
    body = (await request.json()) as PatchItemPayload;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();

    if (body.resetChecked === true) {
      await resetCheckedShoppingListItems(user.id, id, { supabase });
      return NextResponse.json(
        { reset: true },
        { status: 200, headers: NO_STORE_HEADERS },
      );
    }

    if (!body.itemId) {
      return NextResponse.json(
        { error: 'Indica itemId para modificar el ítem.' },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const item = await updateShoppingListItem(
      user.id,
      id,
      body.itemId,
      body,
      { supabase },
    );

    return NextResponse.json(
      { item },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error actualizando el ítem.');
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
        error: 'Inicia sesión para quitar ítems de esta lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  const { searchParams } = new URL(request.url);
  const itemId = searchParams.get('itemId') ?? '';

  if (!itemId) {
    return NextResponse.json(
      { error: 'Indica itemId en la query para quitar el ítem.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    await deleteShoppingListItem(user.id, id, itemId, { supabase });

    return NextResponse.json(
      { deleted: true },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error eliminando el ítem.');
  }
}

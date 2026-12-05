import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import { DEFAULT_POSTAL_CODE, isValidPostalCode } from '@/lib/search-service';
import {
  createShoppingList,
  listUserShoppingLists,
  ShoppingListServiceError,
  type ShoppingListInput,
} from '@/lib/shopping-lists-service';
import { isSupabaseConfigured } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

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

export async function GET(request: Request) {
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
        error: 'Inicia sesión para consultar tus listas de compra.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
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

  const includeArchived = searchParams.get('includeArchived') === 'true';

  try {
    const supabase = await createSupabaseServerClient();
    const overview = await listUserShoppingLists(
      user.id,
      { postalCode: rawCp, includeArchived },
      { supabase },
    );

    return NextResponse.json(overview, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error cargando tus listas de compra.');
  }
}

type CreateListPayload = ShoppingListInput & {
  preloadCategoryItems?: boolean;
};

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
        error: 'Inicia sesión para crear listas de compra.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  let body: CreateListPayload;
  try {
    body = (await request.json()) as CreateListPayload;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const list = await createShoppingList(user.id, body, { supabase });

    return NextResponse.json(
      { list },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error creando la lista de compra.');
  }
}

import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import {
  createShoppingListSection,
  deleteShoppingListSection,
  ShoppingListServiceError,
  updateShoppingListSection,
  type ListSectionInput,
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
        error: 'Inicia sesión para crear secciones en esta lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  let body: ListSectionInput;
  try {
    body = (await request.json()) as ListSectionInput;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const section = await createShoppingListSection(user.id, id, body, {
      supabase,
    });

    return NextResponse.json(
      { section },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error creando la sección.');
  }
}

type PatchSectionPayload = Partial<ListSectionInput> & {
  sectionId?: string;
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
        error: 'Inicia sesión para modificar secciones de esta lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  let body: PatchSectionPayload;
  try {
    body = (await request.json()) as PatchSectionPayload;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (!body.sectionId) {
    return NextResponse.json(
      { error: 'Indica sectionId para modificar la sección.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const section = await updateShoppingListSection(
      user.id,
      id,
      body.sectionId,
      body,
      { supabase },
    );

    return NextResponse.json(
      { section },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error actualizando la sección.');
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
        error: 'Inicia sesión para eliminar secciones de esta lista.',
        loginUrl: '/login?next=/listas',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  const { searchParams } = new URL(request.url);
  const sectionId = searchParams.get('sectionId') ?? '';

  if (!sectionId) {
    return NextResponse.json(
      { error: 'Indica sectionId en la query para eliminar la sección.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    await deleteShoppingListSection(user.id, id, sectionId, { supabase });

    return NextResponse.json(
      { deleted: true },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error eliminando la sección.');
  }
}

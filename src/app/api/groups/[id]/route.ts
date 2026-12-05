import { NextResponse } from 'next/server';
import { createSupabaseServerClient, getOptionalUser } from '@/lib/auth';
import {
  CustomCategoryServiceError,
  deleteCustomCategory,
  fetchCustomCategoryDetail,
  isValidUuid,
  updateCustomCategory,
  type CustomCategoryInput,
} from '@/lib/custom-categories-service';
import { DEFAULT_POSTAL_CODE, isValidPostalCode } from '@/lib/search-service';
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
        error: 'Inicia sesión para consultar este grupo de sustitutos.',
        loginUrl: '/login?next=/grupos',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  if (!isValidUuid(id)) {
    return NextResponse.json(
      { error: 'Identificador de grupo inválido.' },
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
    const detail = await fetchCustomCategoryDetail(
      { userId: user.id, categoryId: id, postalCode: rawCp },
      { supabase },
    );

    if (!detail) {
      return NextResponse.json(
        { error: 'Grupo no encontrado.' },
        { status: 404, headers: NO_STORE_HEADERS },
      );
    }

    return NextResponse.json(detail, {
      status: 200,
      headers: NO_STORE_HEADERS,
    });
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error consultando el detalle del grupo.');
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
        error: 'Inicia sesión para modificar este grupo.',
        loginUrl: '/login?next=/grupos',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  let body: Partial<CustomCategoryInput>;
  try {
    body = (await request.json()) as Partial<CustomCategoryInput>;
  } catch {
    return NextResponse.json(
      { error: 'Cuerpo JSON inválido.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const supabase = await createSupabaseServerClient();
    const group = await updateCustomCategory(user.id, id, body, { supabase });
    return NextResponse.json(
      { group },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error actualizando el grupo.');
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
        error: 'Inicia sesión para eliminar este grupo.',
        loginUrl: '/login?next=/grupos',
      },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const { id } = await context.params;
  try {
    const supabase = await createSupabaseServerClient();
    await deleteCustomCategory(user.id, id, { supabase });
    return NextResponse.json(
      { deleted: true },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (error: unknown) {
    return mapErrorResponse(error, 'Error eliminando el grupo.');
  }
}
